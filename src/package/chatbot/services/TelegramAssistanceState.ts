import type Redis from "ioredis"
import type { GloriaAssistanceResponse } from "./GloriaAssistance.client"

export const TELEGRAM_ASSISTANCE_STATE_VERSION = 3

export type TelegramNotificationStatus = "PENDING" | "DELIVERING" | "DELIVERED"

export type TelegramNotification = {
  status: TelegramNotificationStatus
  updatedAt: number
}

export type TelegramAssistanceFailureCategory =
  "document" | "unavailable" | "timeout" | "internal"

export type TelegramAssistanceSuccessState = {
  version: 3
  kind: "SUCCESS"
  result: GloriaAssistanceResponse
  notification: TelegramNotification
}

export type TelegramAssistanceFailureState = {
  version: 3
  kind: "FAILURE"
  failureCategory: TelegramAssistanceFailureCategory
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

type ParsedTelegramAssistanceSuccessState = Omit<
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

  state.notification = { status, updatedAt: Date.now() }
  await cache.set(key, JSON.stringify(state), "EX", 172800)
  return true
}

function parseSuccessState(
  value: VersionedRecord
): ParsedTelegramAssistanceSuccessState | undefined {
  if (value.kind !== "SUCCESS" || !("result" in value)) return undefined

  const notification = parseNotification(value.notification)
  if (!notification) return undefined

  return {
    version: TELEGRAM_ASSISTANCE_STATE_VERSION,
    kind: "SUCCESS",
    result: value.result,
    notification,
  }
}

function parseFailureState(
  value: VersionedRecord
): TelegramAssistanceFailureState | undefined {
  if (value.kind !== "FAILURE") return undefined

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

  return { status, updatedAt }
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
  return value === "PENDING" || value === "DELIVERING" || value === "DELIVERED"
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
