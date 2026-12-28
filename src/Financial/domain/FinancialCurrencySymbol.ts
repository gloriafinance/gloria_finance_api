import { GenericException } from "@/Shared/domain"

export function requireFinancialCurrencySymbol(value: unknown): string {
  if (typeof value !== "string" || !value || value.trim() !== value) {
    throw new GenericException("Missing or invalid financial currency symbol")
  }
  return value
}
