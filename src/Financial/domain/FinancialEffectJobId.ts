export type FinancialEffect =
  "availability-balance" | "cost-center-master" | "bank-movement"

export function buildFinancialEffectJobId(
  effect: FinancialEffect,
  financialRecordId: string,
  targetId: string
): string {
  const safe = (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, "-")
  return `financial-${effect}-${safe(financialRecordId)}-${safe(targetId)}`
}
