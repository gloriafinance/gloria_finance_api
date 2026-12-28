import type { PurchaseItem } from "../types/PurchaseItem.type"

export type RecordPurchaseRequest = {
  /** Internal idempotency identity for Gloria Assistance or MCP purchase confirmation. */
  sessionId?: string
  costCenterId: string
  financialConceptId: string
  churchId: string
  purchaseDate: Date
  total: number
  tax: number
  description: string
  invoice: string
  items: PurchaseItem[]
  availabilityAccountId: string
  createdBy: string
}
