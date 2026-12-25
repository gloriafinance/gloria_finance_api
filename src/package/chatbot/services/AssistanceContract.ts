import { normalizeTelegramLinkReplyLocale } from "../localization/TelegramLinkReply.localization"
import {
  MAX_EXPENSE_ATTACHMENTS,
  MAX_PURCHASE_ATTACHMENTS,
} from "../types/TelegramFlow.type"

export type AssistanceLocale = "pt-BR" | "es-VE" | "es" | "en"
export type AssistanceCountry = "BR" | "VE"

export const ASSISTANCE_ERROR_CODES = [
  "INVALID_MODEL_RESPONSE",
  "AI_PROVIDER_ERROR",
  "AI_PROVIDER_UNAVAILABLE",
  "AI_PROVIDER_TIMEOUT",
  "INVALID_INPUT",
  "INVALID_JSON",
  "UNSUPPORTED_OPERATION",
  "INTERNAL_ERROR",
] as const

export type AssistanceErrorCode = (typeof ASSISTANCE_ERROR_CODES)[number]

export const ASSISTANCE_EXTRACTION_STATUSES = [
  "VALID",
  "INVALID",
  "INCOMPLETE",
  "REVIEW_REQUIRED",
] as const

export type AssistanceExtractionStatus =
  (typeof ASSISTANCE_EXTRACTION_STATUSES)[number]

export const ASSISTANCE_CLASSIFICATION_STATUSES = [
  "MATCHED",
  "UNDEFINED",
  "ERROR",
  "NOT_EVALUATED",
] as const

export type AssistanceClassificationStatus =
  (typeof ASSISTANCE_CLASSIFICATION_STATUSES)[number]

export type GloriaAssistanceErrorResponse = {
  requestId: string
  error: {
    code: string
    message: string
    field: string | null
    imageIndex: number | null
    retryable: boolean
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}

export function isAssistanceErrorResponse(
  value: unknown
): value is GloriaAssistanceErrorResponse {
  if (!isRecord(value) || !isNonEmptyString(value.requestId)) return false
  const error = value.error
  if (!isRecord(error)) return false
  return (
    typeof error.code === "string" &&
    ASSISTANCE_ERROR_CODES.includes(error.code as AssistanceErrorCode) &&
    isNonEmptyString(error.message) &&
    (typeof error.field === "string" || error.field === null) &&
    (typeof error.imageIndex === "number" || error.imageIndex === null) &&
    (error.imageIndex === null ||
      (Number.isInteger(error.imageIndex) && error.imageIndex >= 0)) &&
    typeof error.retryable === "boolean"
  )
}

export type AssistanceOperationType = "PURCHASE" | "EXPENSE" | "INCOME"

export type AssistanceIncomeMode = "CASH" | "BANK"

/** INCOME accepts zero images for CASH or one image for bank/online. */
export const MAX_INCOME_ATTACHMENTS = 1

/** Upper bound agreed with Gloria Assistance for one extraction request. */
export const MAX_FINANCIAL_CONCEPTS = 200

export function isAssistanceOperation(
  value: unknown
): value is AssistanceOperationType {
  return value === "PURCHASE" || value === "EXPENSE" || value === "INCOME"
}

export function maxAssistanceImages(
  operationType: AssistanceOperationType
): number {
  if (operationType === "EXPENSE") return MAX_EXPENSE_ATTACHMENTS
  if (operationType === "INCOME") return MAX_INCOME_ATTACHMENTS
  return MAX_PURCHASE_ATTACHMENTS
}

export function incomeModeFromImages(
  images: readonly unknown[]
): AssistanceIncomeMode | undefined {
  if (images.length === 0) return "CASH"
  if (images.length === 1) return "BANK"
  return undefined
}

export function toAssistanceCountry(
  country: string
): AssistanceCountry | undefined {
  const normalized = String(country ?? "")
    .trim()
    .toUpperCase()
  return normalized === "BR" || normalized === "VE" ? normalized : undefined
}

export function toAssistanceLocale(
  lang: string,
  country: string
): AssistanceLocale | undefined {
  const assistanceCountry = toAssistanceCountry(country)
  if (!assistanceCountry) return undefined
  const normalized = normalizeTelegramLinkReplyLocale(lang)
  return normalized === "es" && assistanceCountry === "VE"
    ? "es-VE"
    : normalized
}
