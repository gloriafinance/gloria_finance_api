import Redis from "ioredis"
import { readRedisConnectionOptions } from "@/Shared/helpers/ReadRedisConnectionOptions.helper"
import { isActionAvailable, isComplete } from "../types/TelegramFlow.definition"
import {
  TelegramIncomeRegistration,
  type TelegramIncomeRegistrationDependencies,
} from "./TelegramIncomeRegistration"
import { UserMongoRepository } from "@/SecuritySystem/infrastructure"
import { AuthorizationService } from "@/SecuritySystem/applications/rbac/AuthorizationService"
import { PermissionMongoRepository } from "@/SecuritySystem/infrastructure/persistence/PermissionMongoRepository"
import { RolePermissionMongoRepository } from "@/SecuritySystem/infrastructure/persistence/RolePermissionMongoRepository"
import { UserAssignmentMongoRepository } from "@/SecuritySystem/infrastructure/persistence/UserAssignmentMongoRepository"
import { CacheProviderService } from "@/Shared/infrastructure"
import {
  ChurchMongoRepository,
  MemberMongoRepository,
} from "@/Church/infrastructure"
import { BankMongoRepository } from "@/Banking/infrastructure/persistence/BankMongoRepository"
import {
  AvailabilityAccountMongoRepository,
  FinancialConfigurationMongoRepository,
  FinancialConceptMongoRepository,
} from "@/FinanceConfig/infrastructure/presistence"
import { QueueRegistry } from "@/package/queue/infrastructure/QueueRegistry"
import { Logger } from "@/Shared/adapter"
import { RequestContext } from "bun-platform-kit"
import { TelegramChatBotService } from "./ChatBot.service"
import { TelegramSessionService } from "./TelegramSession.service"
import { TelegramAccessService } from "./TelegramAccess.service"
import { TelegramLanguageService } from "./TelegramLanguage.service"
import { FinancialTools } from "./chatbot/FinancialTools"
import { TelegramFlowService } from "./TelegramFlow.service"
import { TelegramPendingOperationService } from "./TelegramPendingOperation.service"
import type { TelegramAssistanceCache } from "./TelegramAssistanceState"
import type {
  TelegramAssistanceJobData,
  TelegramSession,
} from "../types/TelegramFlow.type"
import type { TelegramPendingOperation } from "../types/TelegramPendingOperation.type"
import { TelegramReceiptStorage } from "./TelegramReceiptStorage"
import {
  TelegramPurchaseRegistration,
  type TelegramPurchaseRegistrationDependencies,
} from "./TelegramPurchaseRegistration"
import { createRecordPurchase } from "@/Purchases/infrastructure/factories/PurchaseUseCaseFactory"
import { PurchaseMongoRepository } from "@/Purchases/infrastructure/persistence/PurchaseMongoRepository"
import { FinancialMonthValidator } from "@/ConsolidatedFinancial/applications"
import { FinancialYearMongoRepository } from "@/ConsolidatedFinancial/infrastructure"
import { StorageProviderService } from "@/Shared/infrastructure"
import { FinanceRecordMongoRepository } from "@/Financial/infrastructure/persistence/FinanceRecordMongoRepository"
import { createCreateFinancialRecord } from "@/Financial/infrastructure/factories/FinancialRecordUseCaseFactory"
import {
  TelegramExpenseRegistration,
  type TelegramExpenseRegistrationDependencies,
} from "./TelegramExpenseRegistration"
import { validateGloriaAssistanceResponse } from "./GloriaAssistance.client"

export const TELEGRAM_ASSISTANCE_JOB = "TelegramAssistanceJob"
const TELEGRAM_ASSISTANCE_REGISTRATION_JOB_PREFIX =
  "telegram-assistance-registration-"
const TELEGRAM_PURCHASE_REGISTRATION_JOB_PREFIX =
  "telegram-purchase-registration-"
const TELEGRAM_EXPENSE_REGISTRATION_JOB_PREFIX =
  "telegram-expense-registration-"
const logger = Logger("TelegramAssistanceDispatch")

export const buildTelegramAccess = () =>
  new TelegramAccessService(
    UserMongoRepository.getInstance(),
    AuthorizationService.getInstance(
      UserAssignmentMongoRepository.getInstance(),
      RolePermissionMongoRepository.getInstance(),
      PermissionMongoRepository.getInstance(),
      CacheProviderService.getInstance()
    )
  )

export const buildTelegramLanguage = () =>
  new TelegramLanguageService(
    MemberMongoRepository.getInstance(),
    ChurchMongoRepository.getInstance()
  )

export const buildTelegramCatalogs = () =>
  new FinancialTools(
    FinancialConfigurationMongoRepository.getInstance(),
    AvailabilityAccountMongoRepository.getInstance(),
    FinancialConceptMongoRepository.getInstance(),
    BankMongoRepository.getInstance()
  )

export function buildTelegramPurchaseRegistration(): TelegramPurchaseRegistration {
  const storage = StorageProviderService.getInstance()
  const dependencies: TelegramPurchaseRegistrationDependencies = {
    access: buildTelegramAccess(),
    users: UserMongoRepository.getInstance(),
    accounts: AvailabilityAccountMongoRepository.getInstance(),
    configuration: FinancialConfigurationMongoRepository.getInstance(),
    concepts: FinancialConceptMongoRepository.getInstance(),
    purchases: PurchaseMongoRepository.getInstance(),
    financialMonth: new FinancialMonthValidator(
      FinancialYearMongoRepository.getInstance()
    ),
    receiptStorage: new TelegramReceiptStorage(
      new TelegramChatBotService(),
      storage
    ),
    recordPurchase: createRecordPurchase(),
    storage,
  }
  return new TelegramPurchaseRegistration(dependencies)
}

export function buildTelegramExpenseRegistration(): TelegramExpenseRegistration {
  const storage = StorageProviderService.getInstance()
  const dependencies: TelegramExpenseRegistrationDependencies = {
    access: buildTelegramAccess(),
    users: UserMongoRepository.getInstance(),
    accounts: AvailabilityAccountMongoRepository.getInstance(),
    configuration: FinancialConfigurationMongoRepository.getInstance(),
    concepts: FinancialConceptMongoRepository.getInstance(),
    financialRecords: FinanceRecordMongoRepository.getInstance(),
    financialMonth: new FinancialMonthValidator(
      FinancialYearMongoRepository.getInstance()
    ),
    receiptStorage: new TelegramReceiptStorage(
      new TelegramChatBotService(),
      storage
    ),
    createFinancialRecord: createCreateFinancialRecord(),
    storage,
  }
  return new TelegramExpenseRegistration(dependencies)
}

export function buildTelegramIncomeRegistration(): TelegramIncomeRegistration {
  const storage = StorageProviderService.getInstance()
  const dependencies: TelegramIncomeRegistrationDependencies = {
    access: buildTelegramAccess(),
    users: UserMongoRepository.getInstance(),
    accounts: AvailabilityAccountMongoRepository.getInstance(),
    banks: BankMongoRepository.getInstance(),
    concepts: FinancialConceptMongoRepository.getInstance(),
    financialRecords: FinanceRecordMongoRepository.getInstance(),
    financialMonth: new FinancialMonthValidator(
      FinancialYearMongoRepository.getInstance()
    ),
    receiptStorage: new TelegramReceiptStorage(
      new TelegramChatBotService(),
      storage
    ),
    createFinancialRecord: createCreateFinancialRecord(),
    storage,
  }
  return new TelegramIncomeRegistration(dependencies)
}

export async function dispatchTelegramAssistance(
  session: TelegramSession,
  available = isActionAvailable
): Promise<void> {
  if (
    session.action === "INCOME" &&
    (!available(session.action) ||
      session.ready !== true ||
      !isComplete(session) ||
      session.data.costCenterId !== undefined ||
      session.data.financialConceptId !== undefined)
  ) {
    throw new Error("Telegram INCOME dispatch is unavailable")
  }
  const queue = QueueRegistry.getInstance().getQueue(TELEGRAM_ASSISTANCE_JOB)
  if (!queue) {
    logger.error("telegram.assistance.queue_unavailable", {
      sessionId: session.sessionId,
    })
    throw new Error("Telegram Assistance queue unavailable")
  }
  const jobId = buildTelegramAssistanceJobId(session.sessionId)
  const requestId = RequestContext.requestId || crypto.randomUUID()
  const jobData = {
    ...session,
    requestId,
    correlationId: session.sessionId,
    jobId,
  }
  // Await Redis acknowledgement, unlike QueueService.dispatch's fire-and-forget contract.
  await queue.add(TELEGRAM_ASSISTANCE_JOB, jobData, {
    jobId,
    attempts: 3,
    backoff: { type: "exponential", delay: 5000 },
    removeOnComplete: { age: 172800 },
    removeOnFail: { age: 604800 },
  })
  logger.info("telegram.assistance.queued", {
    sessionId: session.sessionId,
    jobId,
    requestId,
    correlationId: session.sessionId,
    churchId: session.churchId,
    userId: session.userId,
    action: session.action,
  })
}

export async function dispatchTelegramRegistration(
  operation: TelegramPendingOperation,
  lang: string,
  available = isActionAvailable
): Promise<void> {
  if (operation.operationType === "INCOME") {
    let validContinuation =
      available("INCOME") &&
      operation.status === "RESOLVED" &&
      Boolean(operation.selectedFinancialConcept) &&
      !("costCenterId" in operation) &&
      operation.options.some(
        (option) => option.id === operation.selectedFinancialConcept?.id
      ) &&
      operation.requestId === operation.assistanceResponse.requestId
    if (validContinuation) {
      try {
        const response = validateGloriaAssistanceResponse(
          operation.assistanceResponse,
          "INCOME",
          operation.options.map((option) => option.id),
          operation.incomeMode
        )
        validContinuation =
          response.status === "VALID" &&
          ["UNDEFINED", "ERROR"].includes(response.financialConcept.status)
      } catch {
        validContinuation = false
      }
    }
    if (!validContinuation)
      throw new Error("Invalid or unavailable income continuation")
  }
  const queue = QueueRegistry.getInstance().getQueue(TELEGRAM_ASSISTANCE_JOB)
  if (!queue) {
    throw new Error("Telegram Assistance queue unavailable")
  }

  const jobId = buildTelegramManualRegistrationJobId(operation)
  const existing = await queue.getJob(jobId)
  if (existing) {
    const state = await existing.getState()
    if (
      state === "waiting" ||
      state === "active" ||
      state === "delayed" ||
      state === "prioritized" ||
      state === "completed"
    ) {
      return
    }
    if (state === "failed") await existing.remove()
  }

  const session: TelegramAssistanceJobData = {
    churchId: operation.churchId,
    userId: operation.userId,
    chatId: operation.chatId,
    telegramUserId: operation.telegramUserId,
    ...(operation.memberId ? { memberId: operation.memberId } : {}),
    sessionId: operation.sessionId,
    requestId: operation.requestId,
    correlationId: operation.sessionId,
    jobId,
    action: operation.operationType,
    lang,
    // The continuation always consumes the cached Assistance response and
    // never uses the region for a new provider request.
    country: operation.operationType === "INCOME" ? operation.country : "",
    stepIndex:
      operation.operationType === "INCOME"
        ? operation.incomeMode === "CASH"
          ? 4
          : 2
        : 3,
    revision: operation.revision,
    page: operation.page,
    options: operation.options,
    ready: true,
    data: {
      ...(operation.operationType === "INCOME"
        ? {
            incomeMode: operation.incomeMode,
            ...(operation.incomeMode === "CASH"
              ? {
                  receivedDate: operation.receivedDate,
                  receivedAmount: operation.receivedAmount,
                }
              : {}),
          }
        : { costCenterId: operation.costCenterId }),
      availabilityAccountId: operation.availabilityAccountId,
      financialConceptId: operation.selectedFinancialConcept?.id,
      description: operation.description,
      attachments: operation.attachments,
    },
  }

  if (session.action === "INCOME" && !isComplete(session))
    throw new Error("Incomplete income continuation")
  await queue.add(TELEGRAM_ASSISTANCE_JOB, session, {
    jobId,
    attempts: 3,
    backoff: { type: "exponential", delay: 5000 },
    removeOnComplete: { age: 172800 },
    removeOnFail: { age: 604800 },
  })
}

export function buildTelegramAssistanceJobId(sessionId: string): string {
  return `${TELEGRAM_ASSISTANCE_REGISTRATION_JOB_PREFIX}${sessionId}`
}

export function buildTelegramPurchaseRegistrationJobId(
  sessionId: string
): string {
  return `${TELEGRAM_PURCHASE_REGISTRATION_JOB_PREFIX}${sessionId}`
}

export function buildTelegramExpenseRegistrationJobId(
  sessionId: string
): string {
  return `${TELEGRAM_EXPENSE_REGISTRATION_JOB_PREFIX}${sessionId}`
}

export function buildTelegramIncomeRegistrationJobId(sessionId: string) {
  return "telegram-income-registration-" + sessionId
}
function buildTelegramManualRegistrationJobId(
  operation: TelegramPendingOperation
): string {
  if (
    operation.operationType === "INCOME" &&
    operation.assistanceResponse.operationType === "INCOME" &&
    Object.hasOwn(operation.assistanceResponse, "income") ===
      (operation.incomeMode === "BANK")
  )
    return buildTelegramIncomeRegistrationJobId(operation.sessionId)
  if (operation.operationType === "PURCHASE") {
    if (operation.assistanceResponse.operationType !== "PURCHASE") {
      throw new Error("Telegram purchase continuation type mismatch")
    }
    return buildTelegramPurchaseRegistrationJobId(operation.sessionId)
  }
  if (operation.operationType === "EXPENSE") {
    if (operation.assistanceResponse.operationType !== "EXPENSE") {
      throw new Error("Telegram expense continuation type mismatch")
    }
    return buildTelegramExpenseRegistrationJobId(operation.sessionId)
  }
  throw new Error("Telegram pending operation type is not supported")
}

export function isTelegramAssistanceRegistrationJob(jobId: string): boolean {
  return jobId.startsWith(TELEGRAM_ASSISTANCE_REGISTRATION_JOB_PREFIX)
}

export function isTelegramPurchaseRegistrationJob(jobId: string): boolean {
  return jobId.startsWith(TELEGRAM_PURCHASE_REGISTRATION_JOB_PREFIX)
}

export function isTelegramExpenseRegistrationJob(jobId: string): boolean {
  return jobId.startsWith(TELEGRAM_EXPENSE_REGISTRATION_JOB_PREFIX)
}

let telegramFlow: TelegramFlowService | undefined
let telegramAssistanceCache: TelegramAssistanceCache | undefined

function getTelegramAssistanceCache(): TelegramAssistanceCache {
  telegramAssistanceCache ??= new Redis({
    ...readRedisConnectionOptions(),
    maxRetriesPerRequest: 1,
  })
  return telegramAssistanceCache
}

export function getTelegramFlow(): TelegramFlowService {
  telegramFlow ??= new TelegramFlowService(
    TelegramSessionService.getInstance(),
    buildTelegramAccess(),
    buildTelegramLanguage(),
    buildTelegramCatalogs(),
    new TelegramChatBotService(),
    dispatchTelegramAssistance,
    TelegramPendingOperationService.getInstance(),
    dispatchTelegramRegistration,
    isActionAvailable,
    getTelegramAssistanceCache()
  )
  return telegramFlow
}
