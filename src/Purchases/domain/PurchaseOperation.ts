import { createHash } from "node:crypto"

export const PURCHASE_OPERATION_TYPE = "PURCHASE" as const

export type PurchaseOperation = {
  operationId: string
  operationType: typeof PURCHASE_OPERATION_TYPE
  sessionId: string
  fingerprint: string
  financialRecordId: string
}

export function buildPurchaseFinancialJobId(operationId: string): string {
  return `purchase-financial-${operationId.replace(/[^a-zA-Z0-9_-]/g, "-")}`
}

export function buildPurchaseOperation(request: {
  churchId: string
  sessionId?: string
  costCenterId: string
  financialConceptId: string
  purchaseDate: Date
  total: number
  tax: number
  description: string
  createdBy: string
  items: Array<{ quantity: number; price: number; name: string }>
  availabilityAccountId: string
}): PurchaseOperation | undefined {
  if (request.sessionId === undefined) return undefined

  const operationId = digest({
    churchId: request.churchId,
    sessionId: request.sessionId,
    operationType: PURCHASE_OPERATION_TYPE,
  })
  const fingerprint = digest({
    churchId: request.churchId,
    sessionId: request.sessionId,
    operationType: PURCHASE_OPERATION_TYPE,
    costCenterId: request.costCenterId,
    financialConceptId: request.financialConceptId,
    purchaseDate: new Date(request.purchaseDate).toISOString(),
    total: Number(request.total),
    tax: Number(request.tax),
    description: request.description,
    createdBy: request.createdBy,
    items: request.items,
    availabilityAccountId: request.availabilityAccountId,
  })

  return {
    operationId: `purchase:${operationId}`,
    operationType: PURCHASE_OPERATION_TYPE,
    sessionId: request.sessionId,
    fingerprint,
    financialRecordId: `urn:financialRecord:purchase:${operationId}`,
  }
}

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex")
}
