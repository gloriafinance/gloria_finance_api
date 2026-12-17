import { FinancialMonthValidator } from "@/ConsolidatedFinancial/applications"
import {
  AccountType,
  ConceptType,
  type IAvailabilityAccountRepository,
  type IFinancialConceptRepository,
  type IFinancialConfigurationRepository,
} from "@/FinanceConfig/domain"
import type { IUserRepository } from "@/SecuritySystem/domain"
import { DomainException } from "@/Shared/domain"
import type { IStorageService } from "@/Shared/domain"
import { Logger } from "@/Shared/adapter"
import { RecordPurchase } from "@/Purchases/applications/RecordPurchase"
import { Purchase } from "@/Purchases/domain"
import type { IPurchaseRepository } from "@/Purchases/domain/interfaces"
import type { RecordPurchaseRequest } from "@/Purchases/domain/requests"
import type { TelegramReceiptStorage } from "./TelegramReceiptStorage"
import type {
  GloriaAssistanceFinancialConcept,
  GloriaAssistanceResponse,
} from "./GloriaAssistance.client"
import type { TelegramAccess } from "./TelegramAccess.service"
import { validateGloriaAssistanceResponse } from "./GloriaAssistance.client"
import type {
  TelegramAction,
  TelegramActor,
  TelegramAttachment,
} from "../types/TelegramFlow.type"

const ASSISTANCE_CURRENCY_SYMBOL: Readonly<Record<string, string>> = {
  BRL: "R$",
  USD: "US$",
  VES: "Bs.",
}

export type TelegramPurchaseRegistrationInput = TelegramActor & {
  action: TelegramAction
  sessionId: string
  description: string
  costCenterId: string
  availabilityAccountId: string
  attachments: TelegramAttachment[]
  response: GloriaAssistanceResponse
  requestedFinancialConcepts: readonly GloriaAssistanceFinancialConcept[]
  selectedFinancialConceptId?: string
}

export type TelegramPurchaseRegistrationResult = {
  purchase: Purchase
  financialConceptName: string
  costCenterName: string
  availabilityAccountName: string
  currencySymbol: string
}

export type TelegramPurchaseRegistrationFailureCategory =
  | "document"
  | "authorization"
  | "catalog"
  | "currency"
  | "period"
  | "conflict"
  | "technical"

export class TelegramPurchaseRegistrationError extends Error {
  constructor(
    readonly category: TelegramPurchaseRegistrationFailureCategory,
    readonly retryable: boolean,
    message: string,
    override readonly cause?: unknown
  ) {
    super(message)
    this.name = "TelegramPurchaseRegistrationError"
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export type TelegramPurchaseRegistrationDependencies = {
  access: Pick<TelegramAccess, "can">
  users: Pick<IUserRepository, "findByUserId">
  accounts: Pick<IAvailabilityAccountRepository, "one">
  configuration: Pick<
    IFinancialConfigurationRepository,
    "findCostCenterByCostCenterId"
  >
  concepts: Pick<IFinancialConceptRepository, "one">
  purchases: Pick<IPurchaseRepository, "one">
  financialMonth: Pick<FinancialMonthValidator, "validate">
  receiptStorage: Pick<TelegramReceiptStorage, "store">
  recordPurchase: Pick<RecordPurchase, "execute">
  storage: Pick<IStorageService, "deleteFile">
}

export class TelegramPurchaseRegistration {
  private readonly logger = Logger(TelegramPurchaseRegistration.name)

  constructor(
    private readonly deps: TelegramPurchaseRegistrationDependencies
  ) {}

  async execute(
    input: TelegramPurchaseRegistrationInput
  ): Promise<TelegramPurchaseRegistrationResult> {
    try {
      return await this.executeValidated(input)
    } catch (error) {
      if (error instanceof TelegramPurchaseRegistrationError) throw error
      throw new TelegramPurchaseRegistrationError(
        "technical",
        true,
        "Telegram purchase registration failed",
        error
      )
    }
  }

  private async executeValidated(
    input: TelegramPurchaseRegistrationInput
  ): Promise<TelegramPurchaseRegistrationResult> {
    this.assertPurchaseOperation(input)
    const user = await this.validateUser(input)
    const response = this.validateResponse(input)
    const purchase = response.purchase
    if (!purchase) {
      throw this.failure("document", "Purchase document is missing")
    }

    const purchaseDate = this.parsePurchaseDate(purchase.purchaseDate)
    const total = this.parseNonNegativeDecimal(purchase.total, false)
    const tax = this.parseNonNegativeDecimal(purchase.tax, true)
    const items = purchase.items.map((item, index) => ({
      name: this.requireProductName(item.name, index),
      quantity: this.parsePositiveDecimal(
        item.quantity,
        `items[${index}].quantity`
      ),
      price: this.parseNonNegativeDecimal(
        item.price,
        true,
        `items[${index}].price`
      ),
      total: this.parseNonNegativeDecimal(
        item.total,
        true,
        `items[${index}].total`
      ),
    }))

    const financialConceptId = this.resolveFinancialConceptId(input, response)
    const [financialConcept, costCenter, availabilityAccount] =
      await Promise.all([
        this.deps.concepts.one({
          financialConceptId,
          churchId: input.churchId,
          active: true,
          type: ConceptType.PURCHASE,
        }),
        this.deps.configuration.findCostCenterByCostCenterId(
          input.costCenterId,
          input.churchId
        ),
        this.deps.accounts.one({
          availabilityAccountId: input.availabilityAccountId,
          churchId: input.churchId,
          active: true,
        }),
      ])

    if (
      !financialConcept ||
      financialConcept.getChurchId() !== input.churchId ||
      financialConcept.getType() !== ConceptType.PURCHASE ||
      financialConcept.isDisable()
    ) {
      throw this.failure("catalog", "Financial concept is not active")
    }
    if (
      !costCenter ||
      costCenter.getChurchId() !== input.churchId ||
      costCenter.toPrimitives().active !== true
    ) {
      throw this.failure("catalog", "Cost center is not active")
    }
    if (
      !availabilityAccount ||
      availabilityAccount.getChurchId() !== input.churchId ||
      availabilityAccount.toPrimitives().active !== true ||
      availabilityAccount.getType() === AccountType.INVESTMENT
    ) {
      throw this.failure("catalog", "Availability account is not eligible")
    }

    const expectedSymbol = ASSISTANCE_CURRENCY_SYMBOL[purchase.currency ?? ""]
    if (!expectedSymbol || availabilityAccount.getSymbol() !== expectedSymbol) {
      throw this.failure("currency", "Document currency is incompatible")
    }

    try {
      await this.deps.financialMonth.validate({
        churchId: input.churchId,
        month: purchaseDate.getUTCMonth() + 1,
        year: purchaseDate.getUTCFullYear(),
      })
    } catch (error) {
      if (error instanceof DomainException) {
        throw this.failure("period", "Financial month is unavailable", error)
      }
      throw error
    }

    const deterministicPurchaseId = Purchase.deterministicPurchaseId(
      input.churchId,
      input.sessionId
    )
    const existing = await this.deps.purchases.one({
      purchaseId: deterministicPurchaseId,
      churchId: input.churchId,
    })

    let invoice = existing?.getInvoiceFile()
    let generatedInvoice: string | undefined
    if (!invoice) {
      generatedInvoice = await this.deps.receiptStorage.store(input.attachments)
      invoice = generatedInvoice
    }

    const request: RecordPurchaseRequest = {
      sessionId: input.sessionId,
      churchId: input.churchId,
      createdBy: user.getName(),
      costCenterId: input.costCenterId,
      availabilityAccountId: input.availabilityAccountId,
      description: input.description,
      financialConceptId,
      purchaseDate,
      total,
      tax,
      items,
      invoice,
    }

    try {
      const registered = await this.deps.recordPurchase.execute(request)
      return {
        purchase: registered,
        financialConceptName: financialConcept.getName(),
        costCenterName: costCenter.getCostCenterName(),
        availabilityAccountName: availabilityAccount.getAccountName(),
        currencySymbol: availabilityAccount.getSymbol(),
      }
    } catch (error) {
      const winner = await this.deps.purchases.one({
        purchaseId: deterministicPurchaseId,
        churchId: input.churchId,
      })

      if (winner && winner.getInvoiceFile() !== invoice) {
        try {
          const registered = await this.deps.recordPurchase.execute({
            ...request,
            invoice: winner.getInvoiceFile(),
          })
          await this.deleteGeneratedInvoice(generatedInvoice)
          return {
            purchase: registered,
            financialConceptName: financialConcept.getName(),
            costCenterName: costCenter.getCostCenterName(),
            availabilityAccountName: availabilityAccount.getAccountName(),
            currencySymbol: availabilityAccount.getSymbol(),
          }
        } catch (winnerError) {
          await this.deleteGeneratedInvoice(generatedInvoice)
          throw this.normalizeRecordPurchaseError(winnerError)
        }
      }

      const normalized = this.normalizeRecordPurchaseError(error)
      if (generatedInvoice && !winner && !normalized.retryable) {
        await this.deleteGeneratedInvoice(generatedInvoice)
      }
      throw normalized
    }
  }

  private assertPurchaseOperation(
    input: TelegramPurchaseRegistrationInput
  ): void {
    if (input.action !== "PURCHASE") {
      throw this.failure("authorization", "Telegram operation is not supported")
    }
  }

  private async validateUser(input: TelegramPurchaseRegistrationInput) {
    const actor: TelegramActor = {
      churchId: input.churchId,
      userId: input.userId,
      chatId: input.chatId,
      telegramUserId: input.telegramUserId,
      ...(input.memberId ? { memberId: input.memberId } : {}),
    }
    if (!(await this.deps.access.can(actor, "PURCHASE"))) {
      throw this.failure("authorization", "Telegram purchase permission denied")
    }

    const user = await this.deps.users.findByUserId(input.userId)
    if (
      !user ||
      !user.isActive ||
      !user.hasTelegramBotConnected() ||
      user.getChurchId() !== input.churchId ||
      user.getTelegramId() !== input.telegramUserId ||
      user.getTelegramChatId() !== input.chatId ||
      !user.getName().trim()
    ) {
      throw this.failure("authorization", "Telegram user identity is invalid")
    }
    return user
  }

  private validateResponse(
    input: TelegramPurchaseRegistrationInput
  ): GloriaAssistanceResponse {
    let response: GloriaAssistanceResponse
    try {
      response = validateGloriaAssistanceResponse(
        input.response,
        input.requestedFinancialConcepts.map(
          (concept) => concept.financialConceptId
        )
      )
    } catch (error) {
      throw this.failure(
        "document",
        "Gloria Assistance response is invalid",
        error
      )
    }
    if (response.operationType !== input.action) {
      throw this.failure(
        "document",
        "Gloria Assistance operation is incompatible"
      )
    }
    if (response.status !== "VALID" || !response.purchase) {
      throw this.failure("document", "Purchase document is not valid")
    }
    return response
  }

  private resolveFinancialConceptId(
    input: TelegramPurchaseRegistrationInput,
    response: GloriaAssistanceResponse
  ): string {
    const matchedId = response.financialConcept.financialConceptId
    const selectedId = input.selectedFinancialConceptId
    if (response.financialConcept.status === "MATCHED") {
      if (!matchedId || (selectedId && selectedId !== matchedId)) {
        throw this.failure(
          "catalog",
          "Matched financial concept is incompatible"
        )
      }
      return matchedId
    }
    if (
      (response.financialConcept.status !== "UNDEFINED" &&
        response.financialConcept.status !== "ERROR") ||
      !selectedId
    ) {
      throw this.failure(
        "catalog",
        "Manual financial concept selection is required"
      )
    }
    if (
      !input.requestedFinancialConcepts.some(
        (concept) => concept.financialConceptId === selectedId
      )
    ) {
      throw this.failure("catalog", "Selected financial concept is not allowed")
    }
    return selectedId
  }

  private parsePurchaseDate(value: string | null): Date {
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw this.failure("document", "Purchase date is invalid")
    }
    const [year, month, day] = value.split("-").map(Number)
    const date = new Date(Date.UTC(year!, month! - 1, day!))
    if (
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month! - 1 ||
      date.getUTCDate() !== day
    ) {
      throw this.failure("document", "Purchase date is invalid")
    }
    return date
  }

  private parsePositiveDecimal(value: string, field: string): number {
    const parsed = Number(value)
    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw this.failure("document", `${field} is invalid`)
    }
    return parsed
  }

  private parseNonNegativeDecimal(
    value: string,
    allowZero: boolean,
    field = "amount"
  ): number {
    const parsed = Number(value)
    if (!Number.isFinite(parsed) || (allowZero ? parsed < 0 : parsed <= 0)) {
      throw this.failure("document", `${field} is invalid`)
    }
    return parsed
  }

  private requireProductName(value: string | null, index: number): string {
    if (!value || !value.trim()) {
      throw this.failure("document", `items[${index}].name is invalid`)
    }
    return value
  }

  private normalizeRecordPurchaseError(
    error: unknown
  ): TelegramPurchaseRegistrationError {
    if (error instanceof TelegramPurchaseRegistrationError) return error
    if (error instanceof DomainException) {
      if (error.name === "PURCHASE_OPERATION_CONFLICT") {
        return this.failure(
          "conflict",
          "Purchase operation conflicts with stored data",
          error
        )
      }
      if (
        error.name === "FINANCIAL_MONTH_CLOSED" ||
        error.name === "FINANCIAL_MONTH_NOT_FOUND"
      ) {
        return this.failure("period", "Financial month is unavailable", error)
      }
      return this.failure(
        "catalog",
        "Financial catalog is no longer available",
        error
      )
    }
    return new TelegramPurchaseRegistrationError(
      "technical",
      true,
      "Purchase registration failed",
      error
    )
  }

  private failure(
    category: Exclude<TelegramPurchaseRegistrationFailureCategory, "technical">,
    message: string,
    cause?: unknown
  ): TelegramPurchaseRegistrationError {
    return new TelegramPurchaseRegistrationError(
      category,
      false,
      message,
      cause
    )
  }

  private async deleteGeneratedInvoice(invoice?: string): Promise<void> {
    if (!invoice) return
    try {
      await this.deps.storage.deleteFile(invoice)
    } catch (error) {
      this.logger.warn(
        "telegram.purchase_registration.invoice_cleanup_failed",
        {
          error: error instanceof Error ? error.message : String(error),
        }
      )
    }
  }
}
