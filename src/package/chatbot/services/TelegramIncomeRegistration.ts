import {
  incomeBankIdForAvailabilityAccount,
  incomeModeForAccount,
  incomeModeForAvailabilityAccount,
  isIncomeAvailabilityAccountEligible,
} from "./chatbot/FinancialTools"
import {
  isIncomeDate,
  isValidIncomeTimezone,
  parseIncomeAmount,
} from "../types/TelegramIncomeValues"
import { createHash } from "node:crypto"
import type { FinancialMonthValidator } from "@/ConsolidatedFinancial/applications"
import {
  AccountType,
  ConceptType,
  type IAvailabilityAccountRepository,
  type IFinancialConceptRepository,
} from "@/FinanceConfig/domain"
import {
  FinancialRecordOperationConflict,
  FinancialRecordSource,
  FinancialRecordStatus,
  FinancialRecordType,
  TELEGRAM_INCOME_REFERENCE_TYPE,
  type FinanceRecord,
  type FinancialRecordCreateQueue,
} from "@/Financial/domain"
import type { IFinancialRecordRepository } from "@/Financial/domain/interfaces"
import type { IUserRepository } from "@/SecuritySystem/domain"
import type { IBankRepository } from "@/Banking/domain"
import { DomainException } from "@/Shared/domain"
import type { IStorageService } from "@/Shared/domain"
import { Logger } from "@/Shared/adapter"
import { validateGloriaAssistanceResponse } from "./GloriaAssistance.client"
import type {
  GloriaAssistanceIncomeResponse,
  GloriaAssistanceFinancialConcept,
} from "./GloriaAssistance.client"
import type { TelegramAccess } from "./TelegramAccess.service"
import type { TelegramReceiptStorage } from "./TelegramReceiptStorage"
import type { CreateFinancialRecord } from "@/Financial/applications/financeRecord/CreateFinancialRecord"
import {
  DESCRIPTION_MIN_LENGTH,
  DESCRIPTION_MAX_LENGTH,
  type TelegramActor,
  type TelegramAttachment,
} from "../types/TelegramFlow.type"

export const TELEGRAM_INCOME_OPERATION = "INCOME" as const

export type TelegramIncomeRegistrationInput = TelegramActor & {
  action: "INCOME"
  timezone: string
  incomeMode: "CASH" | "BANK"
  receivedAmount?: string
  receivedDate?: string
  sessionId: string
  description: string
  availabilityAccountId: string
  attachments: TelegramAttachment[]
  response: GloriaAssistanceIncomeResponse
  requestedFinancialConcepts: readonly GloriaAssistanceFinancialConcept[]
  selectedFinancialConceptId?: string
}

export type TelegramIncomeRegistrationResult = {
  financialRecord: FinanceRecord
}

export type TelegramIncomeRegistrationFailureCategory =
  "document" | "authorization" | "catalog" | "period" | "conflict" | "technical"

export class TelegramIncomeRegistrationError extends Error {
  constructor(
    readonly category: TelegramIncomeRegistrationFailureCategory,
    readonly retryable: boolean,
    message: string,
    override readonly cause?: unknown
  ) {
    super(message)
    this.name = "TelegramIncomeRegistrationError"
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export type TelegramIncomeRegistrationDependencies = {
  access: Pick<TelegramAccess, "can">
  users: Pick<IUserRepository, "findByUserId">
  accounts: Pick<IAvailabilityAccountRepository, "one">
  banks: Pick<IBankRepository, "one">
  concepts: Pick<IFinancialConceptRepository, "one">
  financialRecords: Pick<IFinancialRecordRepository, "one">
  financialMonth: Pick<FinancialMonthValidator, "validate">
  receiptStorage: Pick<TelegramReceiptStorage, "store">
  createFinancialRecord: Pick<CreateFinancialRecord, "execute">
  storage: Pick<IStorageService, "deleteFile">
}

export class TelegramIncomeRegistration {
  private readonly logger = Logger(TelegramIncomeRegistration.name)

  constructor(private readonly deps: TelegramIncomeRegistrationDependencies) {}

  async execute(
    input: TelegramIncomeRegistrationInput
  ): Promise<TelegramIncomeRegistrationResult> {
    try {
      return await this.executeValidated(input)
    } catch (error) {
      if (error instanceof TelegramIncomeRegistrationError) throw error
      throw new TelegramIncomeRegistrationError(
        "technical",
        true,
        "Telegram income registration failed",
        error
      )
    }
  }

  private async executeValidated(
    input: TelegramIncomeRegistrationInput
  ): Promise<TelegramIncomeRegistrationResult> {
    this.assertIncomeOperation(input)
    const user = await this.validateUser(input)
    const response = this.validateResponse(input)
    const cash = input.incomeMode === "CASH"
    const day = cash ? input.receivedDate : response.income?.date
    const value = cash ? input.receivedAmount : response.income?.amount
    if (
      typeof day !== "string" ||
      !isIncomeDate(day) ||
      !isValidIncomeTimezone(input.timezone) ||
      day >
        new Intl.DateTimeFormat("sv-SE", {
          timeZone: input.timezone,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(new Date())
    )
      throw this.failure("document", "Invalid income date")
    const date = new Date(day + "T00:00:00.000Z")
    if (
      typeof value !== "string" ||
      !/^(0|[1-9]\d*)(?:\.\d{1,2}0*)?$/.test(value)
    )
      throw this.failure("document", "Invalid income precision")
    const canonical = parseIncomeAmount(
      value.replace(/(\.\d{2})0+$/, "$1"),
      "en"
    )
    if (!canonical || (cash && canonical !== value))
      throw this.failure("document", "Invalid income amount")
    const amount = Number(canonical)
    const financialConceptId = this.resolveFinancialConceptId(input, response)
    const financialRecordId = deterministicTelegramIncomeFinancialRecordId(
      input.churchId,
      input.sessionId
    )
    const existing = await this.deps.financialRecords.one({
      financialRecordId,
    })

    const equivalenceRequest = {
      financialRecordId,
      churchId: input.churchId,
      amount,
      date,
      financialConceptId,
      availabilityAccountId: input.availabilityAccountId,
      incomeMode: input.incomeMode,
    }
    if (existing) {
      this.assertExistingRecord(existing, equivalenceRequest)
      return { financialRecord: existing }
    }
    const [financialConcept, availabilityAccount] = await Promise.all([
      this.deps.concepts.one({
        financialConceptId,
        churchId: input.churchId,
      }),
      this.deps.accounts.one({
        availabilityAccountId: input.availabilityAccountId,
        churchId: input.churchId,
      }),
    ])

    if (
      !financialConcept ||
      financialConcept.getChurchId() !== input.churchId ||
      financialConcept.getType() !== ConceptType.INCOME ||
      financialConcept.getFinancialConceptId() !== financialConceptId ||
      financialConcept.isDisable()
    ) {
      throw this.failure("catalog", "Financial concept is not an active INCOME")
    }
    if (!availabilityAccount) {
      throw this.failure("catalog", "Availability account is not eligible")
    }
    if (
      availabilityAccount.getChurchId() !== input.churchId ||
      availabilityAccount.toPrimitives().active !== true ||
      availabilityAccount.getAvailabilityAccountId() !==
        input.availabilityAccountId ||
      incomeModeForAvailabilityAccount(availabilityAccount) !== input.incomeMode
    ) {
      throw this.failure("catalog", "Availability account is not eligible")
    }

    const bankId = incomeBankIdForAvailabilityAccount(availabilityAccount)
    const bank = bankId
      ? await this.deps.banks.one({
          churchId: input.churchId,
          bankId,
        })
      : undefined
    if (
      !isIncomeAvailabilityAccountEligible(
        availabilityAccount,
        bank ?? undefined
      )
    ) {
      this.logger.warn("telegram.income.account_rejected", {
        churchId: input.churchId,
        availabilityAccountId: input.availabilityAccountId,
        reason: bank?.isConnectedProvider()
          ? "automatic_provider_credit"
          : "invalid_or_unowned_bank_link",
      })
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

    const voucher = cash
      ? undefined
      : await this.deps.receiptStorage.store(input.attachments)
    if (!cash && !voucher?.trim())
      throw new Error("Missing stored income voucher")
    const request: FinancialRecordCreateQueue = {
      financialRecordId,
      churchId: input.churchId,
      amount,
      description: input.description,
      date,
      financialRecordType: FinancialRecordType.INCOME,
      source: FinancialRecordSource.AUTO,
      status:
        availabilityAccount.getType() === AccountType.CASH
          ? FinancialRecordStatus.RECONCILED
          : FinancialRecordStatus.CLEARED,
      financialConcept,
      availabilityAccount,
      createdBy: user.getName(),
      ...(cash ? {} : { voucher }),
      reference: {
        type: TELEGRAM_INCOME_REFERENCE_TYPE,
        entityId: financialRecordId,
      },
    }
    let registeredRecord: FinanceRecord | undefined
    try {
      registeredRecord = await this.deps.createFinancialRecord.execute(request)
      this.assertExistingRecord(registeredRecord, equivalenceRequest)
      if (registeredRecord.getVoucher() !== voucher) {
        await this.deleteGeneratedVoucher(voucher)
      }
      return { financialRecord: registeredRecord }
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

  private assertIncomeOperation(input: TelegramIncomeRegistrationInput): void {
    if (input.action !== TELEGRAM_INCOME_OPERATION) {
      throw this.failure("authorization", "Telegram operation is not supported")
    }
    if (
      !input.sessionId.trim() ||
      "costCenterId" in input ||
      input.description.trim().length < DESCRIPTION_MIN_LENGTH ||
      input.description.trim().length > DESCRIPTION_MAX_LENGTH ||
      (input.incomeMode === "CASH"
        ? input.attachments.length !== 0
        : input.incomeMode !== "BANK" ||
          input.attachments.length !== 1 ||
          input.receivedDate !== undefined ||
          input.receivedAmount !== undefined)
    )
      throw this.failure("document", "Invalid income session")
  }
  private async validateUser(input: TelegramIncomeRegistrationInput) {
    const actor: TelegramActor = {
      churchId: input.churchId,
      userId: input.userId,
      chatId: input.chatId,
      telegramUserId: input.telegramUserId,
      ...(input.memberId ? { memberId: input.memberId } : {}),
    }
    if (!(await this.deps.access.can(actor, TELEGRAM_INCOME_OPERATION))) {
      throw this.failure("authorization", "Telegram income permission denied")
    }

    const user = await this.deps.users.findByUserId(input.userId)
    if (
      !user ||
      !user.isActive ||
      user.getUserId() !== input.userId ||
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
    input: TelegramIncomeRegistrationInput
  ): GloriaAssistanceIncomeResponse {
    let response: GloriaAssistanceIncomeResponse
    try {
      response = validateGloriaAssistanceResponse(
        input.response,
        TELEGRAM_INCOME_OPERATION,
        input.requestedFinancialConcepts.map(
          (concept) => concept.financialConceptId
        ),
        input.incomeMode
      )
    } catch (error) {
      throw this.failure(
        "document",
        "Gloria Assistance response is invalid",
        error
      )
    }
    if (response.status !== "VALID") {
      throw this.failure("document", "Income document is not valid")
    }
    return response
  }

  private resolveFinancialConceptId(
    input: TelegramIncomeRegistrationInput,
    response: GloriaAssistanceIncomeResponse
  ): string {
    const matchedId = response.financialConcept.financialConceptId
    const selectedId = input.selectedFinancialConceptId
    if (response.financialConcept.status === "MATCHED") {
      if (
        !matchedId ||
        (selectedId !== undefined && selectedId !== matchedId)
      ) {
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

  private assertExistingRecord(
    existing: FinanceRecord,
    request: {
      financialRecordId: string
      churchId: string
      amount: number
      date: Date
      financialConceptId: string
      incomeMode: "BANK" | "CASH"
      availabilityAccountId: string
    }
  ): void {
    if (
      existing.getFinancialRecordId() !== request.financialRecordId ||
      existing.getCostCenter() != null ||
      incomeModeForAccount(existing.getAvailabilityAccount().accountType) !==
        request.incomeMode ||
      !existing.matchesRequest({
        ...request,
        type: FinancialRecordType.INCOME,
        reference: {
          type: TELEGRAM_INCOME_REFERENCE_TYPE,
          entityId: request.financialRecordId,
        },
      })
    ) {
      throw this.failure(
        "conflict",
        "Existing income conflicts with the requested financial data"
      )
    }
    if (!existing.isSettled()) {
      throw this.failure(
        "conflict",
        "Existing income is not in a settled state"
      )
    }
    if (
      request.incomeMode === "CASH"
        ? existing.getVoucher() !== undefined ||
          existing.getStatus() !== FinancialRecordStatus.RECONCILED
        : !existing.getVoucher()?.trim()
    )
      throw this.failure("conflict", "Inconsistent income voucher or status")
  }
  private normalizeCreateError(
    error: unknown
  ): TelegramIncomeRegistrationError {
    if (error instanceof TelegramIncomeRegistrationError) return error
    if (error instanceof FinancialRecordOperationConflict) {
      return this.failure(
        "conflict",
        "Income operation conflicts with stored data",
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
    return new TelegramIncomeRegistrationError(
      "technical",
      true,
      "Income registration failed",
      error
    )
  }

  private failure(
    category: Exclude<TelegramIncomeRegistrationFailureCategory, "technical">,
    message: string,
    cause?: unknown
  ): TelegramIncomeRegistrationError {
    return new TelegramIncomeRegistrationError(category, false, message, cause)
  }

  private async deleteGeneratedVoucher(voucher?: string): Promise<void> {
    if (!voucher) return
    try {
      await this.deps.storage.deleteFile(voucher)
    } catch (error) {
      this.logger.warn("telegram.income_registration.voucher_cleanup_failed", {
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
}

export function deterministicTelegramIncomeFinancialRecordId(
  churchId: string,
  sessionId: string
): string {
  const serialized = JSON.stringify([
    ["churchId", churchId],
    ["sessionId", sessionId],
    ["operationType", TELEGRAM_INCOME_OPERATION],
  ])
  const digest = createHash("sha256").update(serialized, "utf8").digest("hex")
  return `urn:financialRecord:${digest}`
}
