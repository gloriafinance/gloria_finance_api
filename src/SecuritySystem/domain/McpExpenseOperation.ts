import { AccountType } from "@/FinanceConfig/domain"
import { randomUUID } from "node:crypto"
import {
  AggregateRoot,
  type AggregateRelations,
} from "@abejarano/ts-mongodb-criteria"
import { Urn } from "@/Shared/adapter/Urn"
import type { McpGrantReference } from "@/SecuritySystem/domain/McpGrant"

export enum McpExpenseOperationStatus {
  PENDING = "PENDING",
  CANCELLED = "CANCELLED",
  CONFIRMED = "CONFIRMED",
  EXPIRED = "EXPIRED",
}

export type McpExpenseSelection = {
  availabilityAccountId: string
  accountName: string
  financialConceptId: string
  financialConceptName: string
  costCenterId: string
  costCenterName: string
  accountType: AccountType
  symbol: string
  amount: number
  date: Date
  description?: string
}

type McpExpenseReceipt = {
  financialRecordId: string
  confirmedAt: Date
}

type McpExpenseOperationPrimitives = McpGrantReference &
  McpExpenseSelection & {
    operationId: string
    financialRecordId: string
    createdAt: Date
    expiresAt: Date
  } & (
    | {
        status:
          | McpExpenseOperationStatus.PENDING
          | McpExpenseOperationStatus.CANCELLED
      }
    | {
        status: McpExpenseOperationStatus.CONFIRMED
        receipt: McpExpenseReceipt
      }
  )

const DRAFT_LIFETIME_MS = 15 * 60 * 1000

/** A preparation is not a financial record. Only a later authorized confirmation may record it. */
export class McpExpenseOperation extends AggregateRoot {
  private constructor(private readonly data: McpExpenseOperationPrimitives) {
    super()
  }

  static collectionName(): string {
    return "mcp_expense_operations"
  }

  static relations(): AggregateRelations {
    return {}
  }

  static create(
    reference: McpGrantReference,
    selection: McpExpenseSelection,
    now: Date
  ): McpExpenseOperation {
    const operationId = randomUUID()
    return new McpExpenseOperation({
      ...reference,
      ...selection,
      operationId,
      financialRecordId: Urn.create({
        entity: "financialRecord",
        entityId: operationId,
      }),
      status: McpExpenseOperationStatus.PENDING,
      createdAt: now,
      expiresAt: new Date(now.getTime() + DRAFT_LIFETIME_MS),
    })
  }

  static fromPrimitives(
    data: McpExpenseOperationPrimitives
  ): McpExpenseOperation {
    return new McpExpenseOperation({ ...data })
  }

  statusAt(now: Date): McpExpenseOperationStatus {
    return this.data.status === McpExpenseOperationStatus.PENDING &&
      this.data.expiresAt.getTime() <= now.getTime()
      ? McpExpenseOperationStatus.EXPIRED
      : this.data.status
  }

  toPrimitives(): McpExpenseOperationPrimitives {
    return { ...this.data }
  }
}
