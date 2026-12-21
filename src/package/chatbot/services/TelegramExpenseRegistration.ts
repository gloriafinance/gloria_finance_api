import { createHash } from "node:crypto"
import { FinancialMonthValidator } from "@/ConsolidatedFinancial/applications"
import {
  AccountType,
  ConceptType,
  type IAvailabilityAccountRepository,
  type IFinancialConceptRepository,
  type IFinancialConfigurationRepository,
} from "@/FinanceConfig/domain"
import {
  FinancialRecordOperationConflict,
  FinancialRecordSource,
  FinancialRecordStatus,
  FinancialRecordType,
  TELEGRAM_EXPENSE_REFERENCE_TYPE,
  type FinancialRecordCreateQueue,
} from "@/Financial/domain"
import type { IFinancialRecordRepository } from "@/Financial/domain/interfaces"
import type { IUserRepository } from "@/SecuritySystem/domain"
import { DomainException } from "@/Shared/domain"
import type { IStorageService } from "@/Shared/domain"
import { Logger } from "@/Shared/adapter"
import { validateGloriaAssistanceResponse } from "./GloriaAssistance.client"
import type {
  GloriaAssistanceExpenseResponse,
  GloriaAssistanceFinancialConcept,
} from "./GloriaAssistance.client"
import type { TelegramAccess } from "./TelegramAccess.service"
import type { TelegramReceiptStorage } from "./TelegramReceiptStorage"
import type { CreateFinancialRecord } from "@/Financial/applications/financeRecord/CreateFinancialRecord"
import type {
  TelegramActor,
  TelegramAttachment,
} from "../types/TelegramFlow.type"

export const TELEGRAM_EXPENSE_OPERATION = "EXPENSE" as const

export type TelegramExpenseRegistrationInput = TelegramActor & {
  action: "EXPENSE"
  sessionId: string
  description: string
  costCenterId: string
  availabilityAccountId: string
  attachments: TelegramAttachment[]
  response: GloriaAssistanceExpenseResponse
  requestedFinancialConcepts: readonly GloriaAssistanceFinancialConcept[]
  selectedFinancialConceptId?: string
}

export type TelegramExpenseRegistrationResult = {
  financialRecord: import("@/Financial/domain").FinanceRecord
  financialConceptName: string
  costCenterName: string
  availabilityAccountName: string
  currencySymbol: string
}

export type TelegramExpenseRegistrationFailureCategory =
  "document" | "authorization" | "catalog" | "period" | "conflict" | "technical"

export class TelegramExpenseRegistrationError extends Error {
  constructor(
    readonly category: TelegramExpenseRegistrationFailureCategory,
    readonly retryable: boolean,
    message: string,
    override readonly cause?: unknown
  ) {
    super(message)
    this.name = "TelegramExpenseRegistrationError"
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export type TelegramExpenseRegistrationDependencies = {
  access: Pick<TelegramAccess, "can">
  users: Pick<IUserRepository, "findByUserId">
  accounts: Pick<IAvailabilityAccountRepository, "one">
  configuration: Pick<
    IFinancialConfigurationRepository,
    "findCostCenterByCostCenterId"
  >
  concepts: Pick<IFinancialConceptRepository, "one">
  financialRecords: Pick<IFinancialRecordRepository, "one">
  financialMonth: Pick<FinancialMonthValidator, "validate">
  receiptStorage: Pick<TelegramReceiptStorage, "store">
  createFinancialRecord: Pick<CreateFinancialRecord, "execute">
  storage: Pick<IStorageService, "deleteFile">
}

export class TelegramExpenseRegistration {
  private readonly logger = Logger(TelegramExpenseRegistration.name)

  constructor(private readonly deps: TelegramExpenseRegistrationDependencies) {}

  async execute(
    input: TelegramExpenseRegistrationInput
  ): Promise<TelegramExpenseRegistrationResult> {
    try {
      return await this.executeValidated(input)
    } catch (error) {
      if (error instanceof TelegramExpenseRegistrationError) throw error
      throw new TelegramExpenseRegistrationError(
        "technical",
        true,
        "Telegram expense registration failed",
        error
      )
    }
  }

  private async executeValidated(
    input: TelegramExpenseRegistrationInput
  ): Promise<TelegramExpenseRegistrationResult> {
    this.assertExpenseOperation(input)
    const user = await this.validateUser(input)
    const response = this.validateResponse(input)
    const expense = response.expense
    if (!expense) {
      throw this.failure("document", "Expense document is missing")
    }

    const date = this.parseDate(expense.date)
    const amount = this.parsePositiveDecimal(expense.amount)
    const financialConceptId = this.resolveFinancialConceptId(input, response)
    const financialRecordId = deterministicTelegramExpenseFinancialRecordId(
      input.churchId,
      input.sessionId
    )
    const existing = await this.deps.financialRecords.one({
      financialRecordId,
    })

    if (existing) {
      if (existing.getChurchId() !== input.churchId) {
        throw this.failure(
          "conflict",
          "Expense identity belongs to another church"
        )
      }
      this.assertExistingRecord(existing, {
        financialRecordId,
        churchId: input.churchId,
        amount,
        date,
        financialConceptId,
        availabilityAccountId: input.availabilityAccountId,
        costCenterId: input.costCenterId,
      })
      return this.existingResult(existing)
    }

    const [financialConcept, costCenter, availabilityAccount] =
      await Promise.all([
        this.deps.concepts.one({
          financialConceptId,
          churchId: input.churchId,
        }),
        this.deps.configuration.findCostCenterByCostCenterId(
          input.costCenterId,
          input.churchId
        ),
        this.deps.accounts.one({
          availabilityAccountId: input.availabilityAccountId,
          churchId: input.churchId,
        }),
      ])

    if (
      !financialConcept ||
      financialConcept.getChurchId() !== input.churchId ||
      financialConcept.getType() !== ConceptType.OUTGO ||
      financialConcept.isDisable()
    ) {
      throw this.failure("catalog", "Financial concept is not an active OUTGO")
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
      !availabilityAccount.toPrimitives().active ||
      availabilityAccount.getType() === AccountType.INVESTMENT
    ) {
      throw this.failure("catalog", "Availability account is not eligible")
    }

    try {
      await this.deps.financialMonth.validate({
        churchId: input.churchId,
        month: date.getUTCMonth() + 1,
        year: date.getUTCFullYear(),
      })
    } catch (error) {
      if (error instanceof DomainException) {
        throw this.failure("period", "Financial month is unavailable", error)
      }
      throw error
    }

    const voucher = await this.deps.receiptStorage.store(input.attachments)
    const request: FinancialRecordCreateQueue = {
      financialRecordId,
      churchId: input.churchId,
      amount,
      description: input.description,
      date,
      financialRecordType: FinancialRecordType.OUTGO,
      source: FinancialRecordSource.AUTO,
      status:
        availabilityAccount.getType() === AccountType.CASH
          ? FinancialRecordStatus.RECONCILED
          : FinancialRecordStatus.CLEARED,
      costCenter,
      financialConcept,
      availabilityAccount,
      createdBy: user.getName(),
      voucher,
      reference: {
        type: TELEGRAM_EXPENSE_REFERENCE_TYPE,
        entityId: financialRecordId,
      },
    }
    const equivalenceRequest = {
      financialRecordId,
      churchId: input.churchId,
      amount,
      date,
      financialConceptId,
      availabilityAccountId: input.availabilityAccountId,
      costCenterId: input.costCenterId,
    }

    let registeredRecord: import("@/Financial/domain").FinanceRecord | undefined
    try {
      registeredRecord = await this.deps.createFinancialRecord.execute(request)
      this.assertExistingRecord(registeredRecord, equivalenceRequest)
      if (registeredRecord.getVoucher() !== voucher) {
        await this.deleteGeneratedVoucher(voucher)
      }
      return {
        financialRecord: registeredRecord,
        financialConceptName: registeredRecord.getFinancialConcept().getName(),
        costCenterName:
          registeredRecord.getCostCenter()?.name ??
          costCenter.getCostCenterName(),
        availabilityAccountName:
          registeredRecord.getAvailabilityAccount().accountName,
        currencySymbol: registeredRecord.getAvailabilityAccount().symbol,
      }
    } catch (error) {
      const normalized = this.normalizeCreateError(error)
      if (
        !normalized.retryable &&
        (!registeredRecord || registeredRecord.getVoucher() !== voucher)
      ) {
        await this.deleteGeneratedVoucher(voucher)
      }
      throw normalized
    }
  }

  private assertExpenseOperation(
    input: TelegramExpenseRegistrationInput
  ): void {
    if (input.action !== TELEGRAM_EXPENSE_OPERATION) {
      throw this.failure("authorization", "Telegram operation is not supported")
    }
    if (input.attachments.length !== 1) {
      throw this.failure(
        "document",
        "EXPENSE requires exactly one Telegram attachment"
      )
    }
  }

  private async validateUser(input: TelegramExpenseRegistrationInput) {
    const actor: TelegramActor = {
      churchId: input.churchId,
      userId: input.userId,
      chatId: input.chatId,
      telegramUserId: input.telegramUserId,
      ...(input.memberId ? { memberId: input.memberId } : {}),
    }
    if (!(await this.deps.access.can(actor, TELEGRAM_EXPENSE_OPERATION))) {
      throw this.failure("authorization", "Telegram expense permission denied")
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
    input: TelegramExpenseRegistrationInput
  ): GloriaAssistanceExpenseResponse {
    let response: GloriaAssistanceExpenseResponse
    try {
      response = validateGloriaAssistanceResponse(
        input.response,
        TELEGRAM_EXPENSE_OPERATION,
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
    if (response.status !== "VALID" || !response.expense) {
      throw this.failure("document", "Expense document is not valid")
    }
    return response
  }

  private resolveFinancialConceptId(
    input: TelegramExpenseRegistrationInput,
    response: GloriaAssistanceExpenseResponse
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

  private parseDate(value: string | null): Date {
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw this.failure("document", "Expense date is invalid")
    }
    const [year, month, day] = value.split("-").map(Number)
    const date = new Date(Date.UTC(year!, month! - 1, day!))
    if (
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month! - 1 ||
      date.getUTCDate() !== day
    ) {
      throw this.failure("document", "Expense date is invalid")
    }
    return date
  }

  private parsePositiveDecimal(value: string | null): number {
    if (
      value === null ||
      value.length === 0 ||
      value.length > 64 ||
      !/^(0|[1-9]\d*)(\.\d+)?$/.test(value)
    ) {
      throw this.failure("document", "Expense amount is invalid")
    }
    const parsed = Number(value)
    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw this.failure("document", "Expense amount is invalid")
    }
    return parsed
  }

  private assertExistingRecord(
    existing: import("@/Financial/domain").FinanceRecord,
    request: {
      financialRecordId: string
      churchId: string
      amount: number
      date: Date
      financialConceptId: string
      availabilityAccountId: string
      costCenterId: string
    }
  ): void {
    if (
      !existing.matchesRequest({
        ...request,
        type: FinancialRecordType.OUTGO,
        reference: {
          type: TELEGRAM_EXPENSE_REFERENCE_TYPE,
          entityId: request.financialRecordId,
        },
      })
    ) {
      throw this.failure(
        "conflict",
        "Existing expense conflicts with the requested financial data"
      )
    }
    if (!existing.isSettled()) {
      throw this.failure(
        "conflict",
        "Existing expense is not in a settled state"
      )
    }
    if (!existing.getVoucher()) {
      throw this.failure(
        "conflict",
        "Existing expense has no voucher reference"
      )
    }
  }

  private existingResult(
    record: import("@/Financial/domain").FinanceRecord
  ): TelegramExpenseRegistrationResult {
    const concept = record.getFinancialConcept()
    const account = record.getAvailabilityAccount()
    return {
      financialRecord: record,
      financialConceptName: concept.getName(),
      costCenterName: record.getCostCenter()?.name ?? "",
      availabilityAccountName: account.accountName,
      currencySymbol: account.symbol,
    }
  }

  private normalizeCreateError(
    error: unknown
  ): TelegramExpenseRegistrationError {
    if (error instanceof TelegramExpenseRegistrationError) return error
    if (error instanceof FinancialRecordOperationConflict) {
      return this.failure(
        "conflict",
        "Expense operation conflicts with stored data",
        error
      )
    }
    if (error instanceof DomainException) {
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
    return new TelegramExpenseRegistrationError(
      "technical",
      true,
      "Expense registration failed",
      error
    )
  }

  private failure(
    category: Exclude<TelegramExpenseRegistrationFailureCategory, "technical">,
    message: string,
    cause?: unknown
  ): TelegramExpenseRegistrationError {
    return new TelegramExpenseRegistrationError(category, false, message, cause)
  }

  private async deleteGeneratedVoucher(voucher?: string): Promise<void> {
    if (!voucher) return
    try {
      await this.deps.storage.deleteFile(voucher)
    } catch (error) {
      this.logger.warn("telegram.expense_registration.voucher_cleanup_failed", {
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
}

export function deterministicTelegramExpenseFinancialRecordId(
  churchId: string,
  sessionId: string
): string {
  const serialized = JSON.stringify([
    ["churchId", churchId],
    ["sessionId", sessionId],
    ["operationType", TELEGRAM_EXPENSE_OPERATION],
  ])
  const digest = createHash("sha256").update(serialized, "utf8").digest("hex")
  return `urn:financialRecord:${digest}`
}
