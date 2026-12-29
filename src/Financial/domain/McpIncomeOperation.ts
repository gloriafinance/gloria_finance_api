import { randomUUID } from "node:crypto"
import {
  AggregateRoot,
  type AggregateRelations,
} from "@abejarano/ts-mongodb-criteria"
import { Urn } from "@/Shared/adapter/Urn"
import type { McpGrantReference } from "@/SecuritySystem/domain/McpGrant"

export enum McpIncomeOperationStatus {
  PENDING = "PENDING",
  CANCELLED = "CANCELLED",
  CONFIRMED = "CONFIRMED",
  EXPIRED = "EXPIRED",
}

export type McpIncomeSelection = {
  availabilityAccountId: string
  accountName: string
  /** Present only for a manually recorded BANK income; CASH has no bank source. */
  bankId?: string
  financialConceptId: string
  financialConceptName: string
  symbol: string
  amount: number
  date: Date
  description?: string
}

type McpIncomeReceipt = {
  financialRecordId: string
  confirmedAt: Date
}

type McpIncomeOperationPrimitives = McpGrantReference &
  McpIncomeSelection & {
    operationId: string
    financialRecordId: string
    createdAt: Date
    expiresAt: Date
  } & (
    | {
        status:
          McpIncomeOperationStatus.PENDING | McpIncomeOperationStatus.CANCELLED
      }
    | { status: McpIncomeOperationStatus.CONFIRMED; receipt: McpIncomeReceipt }
  )

const DRAFT_LIFETIME_MS = 15 * 60 * 1000

/** A preparation is not a financial record. Only a later human confirmation may settle it. */
export class McpIncomeOperation extends AggregateRoot {
  private constructor(private readonly data: McpIncomeOperationPrimitives) {
    super()
  }

  static collectionName(): string {
    return "mcp_income_operations"
  }

  static relations(): AggregateRelations {
    return {}
  }

  static create(
    reference: McpGrantReference,
    selection: McpIncomeSelection,
    now: Date
  ): McpIncomeOperation {
    const operationId = randomUUID()
    return new McpIncomeOperation({
      ...reference,
      ...selection,
      operationId,
      financialRecordId: Urn.create({
        entity: "financialRecord",
        entityId: operationId,
      }),
      status: McpIncomeOperationStatus.PENDING,
      createdAt: now,
      expiresAt: new Date(now.getTime() + DRAFT_LIFETIME_MS),
    })
  }

  static fromPrimitives(
    data: McpIncomeOperationPrimitives
  ): McpIncomeOperation {
    return new McpIncomeOperation({ ...data })
  }

  statusAt(now: Date): McpIncomeOperationStatus {
    return this.data.status === McpIncomeOperationStatus.PENDING &&
      this.data.expiresAt.getTime() <= now.getTime()
      ? McpIncomeOperationStatus.EXPIRED
      : this.data.status
  }

  toPrimitives(): McpIncomeOperationPrimitives {
    return { ...this.data }
  }
}
