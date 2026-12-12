import { normalizeTelegramLinkReplyLocale } from "../localization/TelegramLinkReply.localization"

export type AssistanceLocale = "pt-BR" | "es-VE" | "es" | "en"
export type AssistanceCountry = "BR" | "VE"

/** Upper bound agreed with Gloria Assistance for one purchase request. */
export const MAX_PURCHASE_CONCEPTS = 200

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
