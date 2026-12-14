import type Redis from "ioredis"
import type { GloriaAssistanceResponse } from "./GloriaAssistance.client"

export const TELEGRAM_ASSISTANCE_STATE_VERSION = 3

export type TelegramNotificationStatus = "PENDING" | "DELIVERING" | "DELIVERED"

export type TelegramAssistanceFailureCategory =
  "document" | "unavailable" | "timeout" | "internal"

export type TelegramAssistanceSuccessState = {
  version: 3
  kind: "SUCCESS"
  result: GloriaAssistanceResponse
  notification: {
    status: TelegramNotificationStatus
    updatedAt: number
  }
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
  notification: {
    status: TelegramNotificationStatus
    updatedAt: number
  }
}

export type TelegramAssistanceState =
  TelegramAssistanceSuccessState | TelegramAssistanceFailureState

export type TelegramAssistanceCache = Pick<Redis, "get" | "set">

export function parseTelegramAssistanceState(
  value: unknown
): TelegramAssistanceState | undefined {
  if (!isRecord(value) || value.version !== TELEGRAM_ASSISTANCE_STATE_VERSION)
    return undefined
  if (value.kind === "SUCCESS") {
    if (!isRecord(value.notification)) return undefined
    if (!isNotificationStatus(value.notification.status)) return undefined
    if (
      typeof value.notification.updatedAt !== "number" ||
      !Number.isFinite(value.notification.updatedAt)
    )
      return undefined
    return value as TelegramAssistanceSuccessState
  }
  if (value.kind !== "FAILURE") return undefined
  if (
    !isFailureCategory(value.failureCategory) ||
    typeof value.retryable !== "boolean" ||
    !isNonEmptyString(value.requestId) ||
    !isNonEmptyString(value.correlationId) ||
    !isRecord(value.notification) ||
    !isNotificationStatus(value.notification.status) ||
    typeof value.notification.updatedAt !== "number" ||
    !Number.isFinite(value.notification.updatedAt)
  ) {
    return undefined
  }
  if (
    value.assistanceRequestId !== undefined &&
    !isNonEmptyString(value.assistanceRequestId)
  ) {
    return undefined
  }
  if (
    value.httpStatus !== undefined &&
    (typeof value.httpStatus !== "number" ||
      !Number.isInteger(value.httpStatus) ||
      value.httpStatus < 100)
  ) {
    return undefined
  }
  if (value.errorCode !== undefined && !isNonEmptyString(value.errorCode))
    return undefined
  return value as TelegramAssistanceFailureState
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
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
