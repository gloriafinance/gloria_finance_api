import type Redis from "ioredis"
import type {
  GloriaAssistanceFinancialConcept,
  GloriaAssistanceResponse,
} from "./GloriaAssistance.client"
import type { TelegramAction, TelegramActor } from "../types/TelegramFlow.type"

export const TELEGRAM_ASSISTANCE_STATE_VERSION = 4

export type TelegramNotificationStatus =
  "PENDING" | "DELIVERING" | "DELIVERED" | "SUPPRESSED"

export type TelegramNotificationDeliveryType =
  "MESSAGE" | "MANUAL_CONCEPT_PROMPT"

export type TelegramNotificationTarget = Pick<
  TelegramActor,
  "churchId" | "userId" | "chatId" | "telegramUserId" | "memberId"
> & {
  action: TelegramAction
  sessionId: string
  correlationId: string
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

export type TelegramAssistanceSuccessState = {
  version: 4
  kind: "SUCCESS"
  generationStatus: "COMPLETED"
  result: GloriaAssistanceResponse
  financialConcepts: GloriaAssistanceFinancialConcept[]
  notification: TelegramNotification
}

export type TelegramAssistanceFailureState = {
  version: 4
  kind: "FAILURE"
  generationStatus: "RETRYABLE" | "TERMINAL"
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

export type TelegramAssistanceCache = Pick<Redis, "get" | "set">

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
  status: TelegramNotificationStatus
): Promise<boolean> {
  const raw = await cache.get(key)
  if (!raw) return false

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return false
  }

  const state = parseTelegramAssistanceState(parsed)
  if (!state) return false

  state.notification = {
    ...state.notification,
    status,
    updatedAt: Date.now(),
  }
  await cache.set(key, JSON.stringify(state), "EX", 172800)
  return true
}

function parseSuccessState(
  value: VersionedRecord
): ParsedTelegramAssistanceSuccessState | undefined {
  if (value.kind !== "SUCCESS" || !("result" in value)) return undefined
  if (value.generationStatus !== "COMPLETED") return undefined

  const notification = parseNotification(value.notification)
  const financialConcepts = value.financialConcepts
  if (!notification) return undefined
  if (!isFinancialConcepts(financialConcepts)) return undefined

  return {
    version: TELEGRAM_ASSISTANCE_STATE_VERSION,
    kind: "SUCCESS",
    generationStatus: "COMPLETED",
    result: value.result,
    financialConcepts,
    notification,
  }
}

function parseFailureState(
  value: VersionedRecord
): TelegramAssistanceFailureState | undefined {
  if (value.kind !== "FAILURE") return undefined

  const failureCategory = value.failureCategory
  const generationStatus = value.generationStatus
  const retryable = value.retryable
  const requestId = value.requestId
  const correlationId = value.correlationId
  const assistanceRequestId = value.assistanceRequestId
  const httpStatus = value.httpStatus
  const errorCode = value.errorCode
  const notification = parseNotification(value.notification)

  if (
    !isFailureCategory(failureCategory) ||
    (generationStatus !== "RETRYABLE" && generationStatus !== "TERMINAL") ||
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
    generationStatus,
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
  return (
    value === "PENDING" ||
    value === "DELIVERING" ||
    value === "DELIVERED" ||
    value === "SUPPRESSED"
  )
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
