import { isDeepStrictEqual } from "node:util"
import { isIncomeDate, parseIncomeAmount } from "../types/TelegramIncomeValues"
import type Redis from "ioredis"
import type {
  GloriaAssistanceFinancialConcept,
  GloriaAssistanceResponse,
} from "./GloriaAssistance.client"
import type { TelegramAction, TelegramActor } from "../types/TelegramFlow.type"
import type { TelegramPendingOperation } from "../types/TelegramPendingOperation.type"

export const TELEGRAM_ASSISTANCE_STATE_VERSION = 4

export type TelegramNotificationStatus = "PENDING" | "DELIVERED" | "SUPPRESSED"

export type TelegramNotificationDeliveryType =
  "MESSAGE" | "MANUAL_CONCEPT_PROMPT"

export type TelegramNotificationTarget = Pick<
  TelegramActor,
  "churchId" | "userId" | "chatId" | "telegramUserId" | "memberId"
> & {
  action: TelegramAction
  sessionId: string
  correlationId: string
  deliveryId: string
  lang: string
  deliveryType: TelegramNotificationDeliveryType
  message: string
}

export type TelegramNotification = {
  status: TelegramNotificationStatus
  updatedAt: number
} & TelegramNotificationTarget

export type TelegramAssistanceFailureCategory =
  "document" | "unavailable" | "timeout" | "internal"

export type TelegramPurchaseRegistrationStatus = "REGISTERED" | "FAILED"

export type TelegramRegistrationState = {
  status: TelegramPurchaseRegistrationStatus
  category?:
    | "document"
    | "authorization"
    | "catalog"
    | "period"
    | "conflict"
    | "technical"
  updatedAt: number
}

export type TelegramAssistanceSuccessState = {
  version: 4
  kind: "SUCCESS"
  result: GloriaAssistanceResponse
  incomeSessionKey?: string
  financialConcepts: GloriaAssistanceFinancialConcept[]
  pendingOperation?: TelegramPendingOperation
  registration?: TelegramRegistrationState
  notification: TelegramNotification
}

export type TelegramAssistanceFailureState = {
  version: 4
  kind: "FAILURE"
  failureCategory: TelegramAssistanceFailureCategory
  /** Evidence copied from the provider envelope; not the execution decision. */
  retryable: boolean
  requestId: string
  correlationId: string
  assistanceRequestId?: string
  httpStatus?: number
  errorCode?: string
  notification: TelegramNotification
}

export type TelegramAssistanceState =
  TelegramAssistanceSuccessState | TelegramAssistanceFailureState

export type ParsedTelegramAssistanceSuccessState = Omit<
  TelegramAssistanceSuccessState,
  "result"
> & {
  result: unknown
}

export type ParsedTelegramAssistanceState =
  ParsedTelegramAssistanceSuccessState | TelegramAssistanceFailureState

export type TelegramAssistanceCache = Pick<Redis, "get" | "set" | "eval">

const REPLACE_STATE_CAS_LUA = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
return 1
`

export const TELEGRAM_ASSISTANCE_STATE_TTL_SECONDS = 172800
const NOTIFICATION_STATUS_CAS_ATTEMPTS = 3
const SELECTION_EVIDENCE_CAS_ATTEMPTS = 3

export function telegramAssistanceStateKey(target: {
  churchId: string
  userId: string
  sessionId: string
}): string {
  return (
    "telegram:assistance:state:v4" +
    ":" +
    [target.churchId, target.userId, target.sessionId]
      .map(encodeURIComponent)
      .join(":")
  )
}

export function incomeSelectionOptionsAreValid(
  originalOptions: readonly { id: string }[],
  currentOptions: readonly { id: string }[],
  selectedId: string
): boolean {
  const originalIds = new Set(originalOptions.map((option) => option.id))
  const currentIds = currentOptions.map((option) => option.id)
  return (
    new Set(currentIds).size === currentIds.length &&
    currentIds.every((id) => originalIds.has(id)) &&
    currentIds.includes(selectedId)
  )
}

export async function replaceTelegramAssistanceState(
  cache: TelegramAssistanceCache,
  key: string,
  expectedRaw: string,
  nextState: unknown
): Promise<boolean> {
  const result = await cache.eval(
    REPLACE_STATE_CAS_LUA,
    1,
    key,
    expectedRaw,
    JSON.stringify(nextState),
    String(TELEGRAM_ASSISTANCE_STATE_TTL_SECONDS)
  )
  return result === 1 || result === "1"
}

export function parseTelegramAssistanceState(
  value: unknown
): ParsedTelegramAssistanceState | undefined {
  if (!isRecord(value)) return undefined

  if (!isVersionedRecord(value)) return undefined

  if (value.kind === "SUCCESS") return parseSuccessState(value)
  if (value.kind === "FAILURE") return parseFailureState(value)

  return undefined
}

export async function markTelegramNotificationStatus(
  cache: TelegramAssistanceCache,
  key: string,
  status: TelegramNotificationStatus,
  expectedDeliveryId: string
): Promise<boolean> {
  let raw = await cache.get(key)
  for (
    let attempt = 0;
    raw && attempt < NOTIFICATION_STATUS_CAS_ATTEMPTS;
    attempt++
  ) {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return false
    }

    const state = parseTelegramAssistanceState(parsed)
    if (!state || !isRecord(parsed) || !isRecord(parsed.notification)) {
      return false
    }
    if (state.notification.deliveryId !== expectedDeliveryId) return false

    const nextState = {
      ...parsed,
      notification: {
        ...parsed.notification,
        status,
        updatedAt: Date.now(),
      },
    }
    if (await replaceTelegramAssistanceState(cache, key, raw, nextState)) {
      return true
    }

    raw = await cache.get(key)
    if (!raw) return false
  }
  return false
}

export async function persistTelegramResolvedSelection(
  cache: TelegramAssistanceCache,
  key: string,
  operation: TelegramPendingOperation
): Promise<void> {
  if (
    operation.status !== "RESOLVED" ||
    !operation.selectedFinancialConcept?.id.trim() ||
    !operation.selectedFinancialConcept.name.trim()
  ) {
    throw new Error("Telegram resolved selection is incomplete")
  }

  for (let attempt = 0; attempt < SELECTION_EVIDENCE_CAS_ATTEMPTS; attempt++) {
    const raw = await cache.get(key)
    if (!raw) throw new Error("Telegram Assistance state is missing")

    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new Error("Telegram Assistance state is invalid")
    }
    const state = parseTelegramAssistanceState(parsed)
    if (!state || state.kind !== "SUCCESS" || !isRecord(parsed)) {
      throw new Error("Telegram Assistance state is invalid")
    }
    if (state.registration) return
    if (state.notification.deliveryType !== "MANUAL_CONCEPT_PROMPT") {
      throw new Error("Telegram Assistance state does not require selection")
    }

    const candidate = state.pendingOperation
    if (
      !candidate ||
      candidate.sessionId !== operation.sessionId ||
      candidate.requestId !== operation.requestId ||
      candidate.operationType !== operation.operationType ||
      candidate.churchId !== operation.churchId ||
      candidate.userId !== operation.userId ||
      candidate.chatId !== operation.chatId ||
      candidate.telegramUserId !== operation.telegramUserId ||
      (candidate.memberId ?? undefined) !== (operation.memberId ?? undefined) ||
      !isDeepStrictEqual(
        candidate.assistanceResponse,
        operation.assistanceResponse
      ) ||
      (candidate.operationType === "INCOME" &&
        operation.operationType === "INCOME" &&
        (candidate.incomeMode !== operation.incomeMode ||
          candidate.country !== operation.country))
    ) {
      throw new Error("Telegram Assistance selection evidence is inconsistent")
    }
    if (
      !isDeepStrictEqual(
        candidate.options.map((option) => option.id),
        state.financialConcepts.map((concept) => concept.financialConceptId)
      ) ||
      !incomeSelectionOptionsAreValid(
        candidate.options,
        operation.options,
        operation.selectedFinancialConcept.id
      ) ||
      !state.financialConcepts.some(
        (concept) =>
          concept.financialConceptId === operation.selectedFinancialConcept?.id
      )
    ) {
      throw new Error(
        "Telegram selected concept is not in the original catalog"
      )
    }

    if (candidate.status === "RESOLVED") {
      if (
        candidate.selectedFinancialConcept?.id !==
          operation.selectedFinancialConcept.id ||
        candidate.selectedFinancialConcept?.name !==
          operation.selectedFinancialConcept.name ||
        candidate.revision !== operation.revision ||
        candidate.page !== operation.page
      ) {
        throw new Error("Telegram resolved selection cannot be changed")
      }
      return
    }

    const nextState = {
      ...parsed,
      pendingOperation: {
        ...candidate,
        status: "RESOLVED",
        selectedFinancialConcept: {
          id: operation.selectedFinancialConcept.id,
          name: operation.selectedFinancialConcept.name,
        },
        revision: operation.revision,
        page: operation.page,
        updatedAt: operation.updatedAt ?? Date.now(),
      },
    }
    if (await replaceTelegramAssistanceState(cache, key, raw, nextState)) {
      return
    }
  }

  throw new Error("Telegram selection evidence could not be persisted")
}

function parseSuccessState(
  value: VersionedRecord
): ParsedTelegramAssistanceSuccessState | undefined {
  if (value.kind !== "SUCCESS" || !("result" in value)) return undefined
  if ("generationStatus" in value) return undefined

  const notification = parseNotification(value.notification)
  const financialConcepts = value.financialConcepts
  if (!notification) return undefined
  if (!isFinancialConcepts(financialConcepts)) return undefined
  const pendingOperation = isPendingOperation(value.pendingOperation)
    ? value.pendingOperation
    : undefined
  if (notification.action === "INCOME") {
    if (
      !isNonEmptyString(value.incomeSessionKey) ||
      !isRecord(value.result) ||
      value.result.operationType !== "INCOME" ||
      !financialConcepts.length ||
      new Set(financialConcepts.map((c) => c.financialConceptId)).size !==
        financialConcepts.length
    )
      return undefined
    if (
      pendingOperation &&
      (!isDeepStrictEqual(pendingOperation.assistanceResponse, value.result) ||
        pendingOperation.requestId !== value.result.requestId ||
        !isDeepStrictEqual(
          pendingOperation.options.map((o) => o.id),
          financialConcepts.map((c) => c.financialConceptId)
        ))
    )
      return undefined
  }
  const registration = isRegistrationState(value.registration)
    ? value.registration
    : undefined
  if (value.registration !== undefined && !registration) return undefined
  if (
    notification.deliveryType === "MANUAL_CONCEPT_PROMPT" &&
    !isPendingOperation(pendingOperation)
  ) {
    return undefined
  }
  if (
    notification.deliveryType === "MESSAGE" &&
    value.pendingOperation !== undefined
  ) {
    return undefined
  }
  if (
    pendingOperation &&
    (pendingOperation.operationType !== notification.action ||
      pendingOperation.sessionId !== notification.sessionId ||
      pendingOperation.churchId !== notification.churchId ||
      pendingOperation.userId !== notification.userId ||
      pendingOperation.chatId !== notification.chatId ||
      pendingOperation.telegramUserId !== notification.telegramUserId ||
      (pendingOperation.memberId ?? undefined) !==
        (notification.memberId ?? undefined))
  ) {
    return undefined
  }
  if (
    pendingOperation?.status === "RESOLVED" &&
    !financialConcepts.some(
      (concept) =>
        concept.financialConceptId ===
        pendingOperation.selectedFinancialConcept?.id
    )
  ) {
    return undefined
  }

  return {
    version: TELEGRAM_ASSISTANCE_STATE_VERSION,
    kind: "SUCCESS",
    result: value.result,
    financialConcepts,
    ...(isNonEmptyString(value.incomeSessionKey)
      ? { incomeSessionKey: value.incomeSessionKey }
      : {}),
    ...(pendingOperation !== undefined ? { pendingOperation } : {}),
    ...(registration !== undefined ? { registration } : {}),
    notification,
  }
}

function parseFailureState(
  value: VersionedRecord
): TelegramAssistanceFailureState | undefined {
  if (value.kind !== "FAILURE") return undefined
  if ("generationStatus" in value) return undefined

  const failureCategory = value.failureCategory
  const retryable = value.retryable
  const requestId = value.requestId
  const correlationId = value.correlationId
  const assistanceRequestId = value.assistanceRequestId
  const httpStatus = value.httpStatus
  const errorCode = value.errorCode
  const notification = parseNotification(value.notification)

  if (
    !isFailureCategory(failureCategory) ||
    typeof retryable !== "boolean" ||
    !isNonEmptyString(requestId) ||
    !isNonEmptyString(correlationId) ||
    !notification ||
    !isOptionalNonEmptyString(assistanceRequestId) ||
    !isOptionalHttpStatus(httpStatus) ||
    !isOptionalNonEmptyString(errorCode)
  ) {
    return undefined
  }

  return {
    version: TELEGRAM_ASSISTANCE_STATE_VERSION,
    kind: "FAILURE",
    failureCategory,
    retryable,
    requestId,
    correlationId,
    ...(assistanceRequestId !== undefined ? { assistanceRequestId } : {}),
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    ...(errorCode !== undefined ? { errorCode } : {}),
    notification,
  }
}

function parseNotification(value: unknown): TelegramNotification | undefined {
  if (!isRecord(value)) return undefined

  const status = value.status
  const updatedAt = value.updatedAt
  if (!isNotificationStatus(status)) return undefined
  if (typeof updatedAt !== "number" || !Number.isFinite(updatedAt)) {
    return undefined
  }

  const churchId = value.churchId
  const userId = value.userId
  const chatId = value.chatId
  const telegramUserId = value.telegramUserId
  const memberId = value.memberId
  const action = value.action
  const sessionId = value.sessionId
  const correlationId = value.correlationId
  const deliveryId = value.deliveryId
  const lang = value.lang
  const deliveryType = value.deliveryType
  const message = value.message
  if (
    !isNonEmptyString(churchId) ||
    !isNonEmptyString(userId) ||
    !isNonEmptyString(chatId) ||
    !isNonEmptyString(telegramUserId) ||
    (memberId !== undefined && !isNonEmptyString(memberId)) ||
    !isTelegramAction(action) ||
    !isNonEmptyString(sessionId) ||
    !isNonEmptyString(correlationId) ||
    !isNonEmptyString(deliveryId) ||
    !isNonEmptyString(lang) ||
    !isNotificationDeliveryType(deliveryType) ||
    !isNonEmptyString(message)
  ) {
    return undefined
  }

  return {
    status,
    updatedAt,
    churchId,
    userId,
    chatId,
    telegramUserId,
    ...(memberId !== undefined ? { memberId } : {}),
    action,
    sessionId,
    correlationId,
    deliveryId,
    lang,
    deliveryType,
    message,
  }
}

function isVersionedRecord(value: unknown): value is VersionedRecord {
  return (
    isRecord(value) &&
    value.version === TELEGRAM_ASSISTANCE_STATE_VERSION &&
    (value.kind === "SUCCESS" || value.kind === "FAILURE")
  )
}

type VersionedRecord = Record<string, unknown> & {
  version: typeof TELEGRAM_ASSISTANCE_STATE_VERSION
  kind: "SUCCESS" | "FAILURE"
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}

function isOptionalNonEmptyString(value: unknown): value is string | undefined {
  return value === undefined || isNonEmptyString(value)
}

function isOptionalHttpStatus(value: unknown): value is number | undefined {
  return (
    value === undefined ||
    (typeof value === "number" &&
      Number.isInteger(value) &&
      value >= 100 &&
      value <= 599)
  )
}

function isNotificationStatus(
  value: unknown
): value is TelegramNotificationStatus {
  return value === "PENDING" || value === "DELIVERED" || value === "SUPPRESSED"
}

function isNotificationDeliveryType(
  value: unknown
): value is TelegramNotificationDeliveryType {
  return value === "MESSAGE" || value === "MANUAL_CONCEPT_PROMPT"
}

function isFailureCategory(
  value: unknown
): value is TelegramAssistanceFailureCategory {
  return (
    value === "document" ||
    value === "unavailable" ||
    value === "timeout" ||
    value === "internal"
  )
}

function isRegistrationState(
  value: unknown
): value is TelegramRegistrationState {
  if (!isRecord(value)) return false
  const category = value.category
  return (
    (value.status === "REGISTERED" || value.status === "FAILED") &&
    (category === undefined ||
      category === "document" ||
      category === "authorization" ||
      category === "catalog" ||
      category === "period" ||
      category === "conflict" ||
      category === "technical") &&
    typeof value.updatedAt === "number" &&
    Number.isFinite(value.updatedAt)
  )
}

function isTelegramAction(value: unknown): value is TelegramAction {
  return value === "PURCHASE" || value === "INCOME" || value === "EXPENSE"
}

function isFinancialConcepts(
  value: unknown
): value is GloriaAssistanceFinancialConcept[] {
  return (
    Array.isArray(value) &&
    value.every(
      (concept) =>
        isRecord(concept) &&
        isNonEmptyString(concept.financialConceptId) &&
        isNonEmptyString(concept.name) &&
        (concept.description === undefined ||
          typeof concept.description === "string")
    )
  )
}

function isPendingOperation(value: unknown): value is TelegramPendingOperation {
  if (!isRecord(value)) return false
  const attachments = value.attachments
  const options = value.options
  const operationType = value.operationType
  const assistanceResponse = value.assistanceResponse
  const optionsValid =
    Array.isArray(options) &&
    options.every(
      (option) =>
        isRecord(option) &&
        isNonEmptyString(option.id) &&
        isNonEmptyString(option.label) &&
        (option.description === undefined ||
          typeof option.description === "string")
    )
  const selected = value.selectedFinancialConcept
  const selectedValid =
    isRecord(selected) &&
    isNonEmptyString(selected.id) &&
    isNonEmptyString(selected.name)
  const pending = value.status === "PENDING"
  const resolved = operationType === "INCOME" && value.status === "RESOLVED"
  return (
    isNonEmptyString(value.sessionId) &&
    isNonEmptyString(value.requestId) &&
    (operationType === "INCOME"
      ? !("costCenterId" in value) &&
        isNonEmptyString(value.country) &&
        Array.isArray(attachments) &&
        isRecord(assistanceResponse) &&
        (value.incomeMode === "CASH"
          ? attachments.length === 0 &&
            !("income" in assistanceResponse) &&
            isNonEmptyString(value.receivedAmount) &&
            parseIncomeAmount(value.receivedAmount, "en") ===
              value.receivedAmount &&
            isNonEmptyString(value.receivedDate) &&
            isIncomeDate(value.receivedDate)
          : value.incomeMode === "BANK" &&
            attachments.length === 1 &&
            "income" in assistanceResponse &&
            !("receivedDate" in value) &&
            !("receivedAmount" in value))
      : (operationType === "PURCHASE" || operationType === "EXPENSE") &&
        isNonEmptyString(value.costCenterId)) &&
    isNonEmptyString(value.churchId) &&
    isNonEmptyString(value.userId) &&
    isNonEmptyString(value.chatId) &&
    isNonEmptyString(value.telegramUserId) &&
    (value.memberId === undefined || isNonEmptyString(value.memberId)) &&
    isNonEmptyString(value.availabilityAccountId) &&
    isNonEmptyString(value.description) &&
    isRecord(assistanceResponse) &&
    assistanceResponse.operationType === operationType &&
    optionsValid &&
    Array.isArray(attachments) &&
    attachments.every(
      (attachment) =>
        isRecord(attachment) &&
        isNonEmptyString(attachment.fileId) &&
        isNonEmptyString(attachment.mimeType) &&
        Number.isInteger(attachment.messageId) &&
        (attachment.fileSize === undefined ||
          (typeof attachment.fileSize === "number" &&
            Number.isFinite(attachment.fileSize)))
    ) &&
    (pending || resolved) &&
    (resolved
      ? selectedValid &&
        (options as Array<Record<string, unknown>>).some(
          (option) => option.id === (selected as Record<string, unknown>).id
        )
      : value.selectedFinancialConcept === undefined) &&
    typeof value.revision === "number" &&
    Number.isInteger(value.revision) &&
    value.revision >= 0 &&
    typeof value.page === "number" &&
    Number.isInteger(value.page) &&
    value.page >= 0 &&
    typeof value.createdAt === "number" &&
    Number.isFinite(value.createdAt) &&
    typeof value.expiresAt === "number" &&
    Number.isFinite(value.expiresAt)
  )
}
