import { toCents } from "@/Shared/domain/money/Money"
import { normalizeTelegramLinkReplyLocale } from "../localization/TelegramLinkReply.localization"

export function parseIncomeAmount(
  input: string,
  lang: string
): string | undefined {
  const english = normalizeTelegramLinkReplyLocale(lang) === "en"
  const pattern = english ? /^(\d+)(?:\.(\d{1,2}))?$/ : /^(\d+)(?:,(\d{1,2}))?$/
  const parts = pattern.exec(input.trim())
  if (!parts?.[1]) return undefined

  const units = parts[1].replace(/^0+(?=\d)/, "")
  const decimals = (parts[2] ?? "").padEnd(2, "0")
  const cents = Number(units + decimals)
  const amount = units + "." + decimals
  const numeric = Number(amount)
  if (
    !Number.isSafeInteger(cents) ||
    cents <= 0 ||
    toCents(numeric) !== cents ||
    numeric.toFixed(2) !== amount
  ) {
    return undefined
  }
  return amount
}

export function isIncomeDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000"))
    return false
  const date = new Date(value)
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  )
}

export function isValidIncomeTimezone(timezone: unknown): boolean {
  if (typeof timezone !== "string" || !timezone.trim()) return false
  try {
    new Intl.DateTimeFormat("sv-SE", { timeZone: timezone }).format(new Date())
    return true
  } catch {
    return false
  }
}

export function parseIncomeDate(
  input: string,
  lang: string
): string | undefined {
  const parts = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(input.trim())
  if (!parts) return undefined
  const [, first, second, year] = parts
  const english = normalizeTelegramLinkReplyLocale(lang) === "en"
  const date = english
    ? `${year}-${first}-${second}`
    : `${year}-${second}-${first}`
  return isIncomeDate(date) ? date : undefined
}
