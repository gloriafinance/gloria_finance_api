import { randomUUID } from "node:crypto"
import {
  AggregateRoot,
  type AggregateRelations,
} from "@abejarano/ts-mongodb-criteria"
import type { AccountType } from "@/FinanceConfig/domain"
import type { PurchaseItem } from "@/Purchases/domain/types/PurchaseItem.type"
import type { McpGrantReference } from "./McpGrant"

export enum McpPurchaseOperationStatus {
  PENDING = "PENDING",
  CONFIRMING = "CONFIRMING",
  CANCELLED = "CANCELLED",
  CONFIRMED = "CONFIRMED",
  EXPIRED = "EXPIRED",
}

export type McpPurchaseSelection = {
  availabilityAccountId: string
  accountName: string
  accountType: AccountType
  financialConceptId: string
  financialConceptName: string
  symbol: string
  total: number
  tax: number
  purchaseDate: Date
  description: string
  items: PurchaseItem[]
  costCenterId: string
  costCenterName: string
}

type McpPurchaseReceipt = {
  purchaseId: string
  invoice: string
  confirmedAt: Date
}

type McpPurchaseOperationPrimitives = McpGrantReference &
  McpPurchaseSelection & {
    operationId: string
    createdAt: Date
    expiresAt: Date
  } & (
    | {
        status:
          | McpPurchaseOperationStatus.PENDING
          | McpPurchaseOperationStatus.CANCELLED
      }
    | {
        status: McpPurchaseOperationStatus.CONFIRMING
        invoice: string
      }
    | {
        status: McpPurchaseOperationStatus.CONFIRMED
        receipt: McpPurchaseReceipt
      }
  )

const DRAFT_LIFETIME_MS = 15 * 60 * 1000

/** A preparation is not a financial record. Only a later human confirmation may register the purchase. */
export class McpPurchaseOperation extends AggregateRoot {
  private constructor(private readonly data: McpPurchaseOperationPrimitives) {
    super()
  }

  static collectionName(): string {
    return "mcp_purchase_operations"
  }

  static relations(): AggregateRelations {
    return {}
  }

  static create(
    reference: McpGrantReference,
    selection: McpPurchaseSelection,
    now: Date
  ): McpPurchaseOperation {
    const operationId = randomUUID()
    return new McpPurchaseOperation({
      ...reference,
      ...selection,
      operationId,
      status: McpPurchaseOperationStatus.PENDING,
      createdAt: now,
      expiresAt: new Date(now.getTime() + DRAFT_LIFETIME_MS),
    })
  }

  static fromPrimitives(
    data: McpPurchaseOperationPrimitives
  ): McpPurchaseOperation {
    return new McpPurchaseOperation({ ...data })
  }

  statusAt(now: Date): McpPurchaseOperationStatus {
    return this.data.status === McpPurchaseOperationStatus.PENDING &&
      this.data.expiresAt.getTime() <= now.getTime()
      ? McpPurchaseOperationStatus.EXPIRED
      : this.data.status
  }

  toPrimitives(): McpPurchaseOperationPrimitives {
    return { ...this.data }
  }
}
