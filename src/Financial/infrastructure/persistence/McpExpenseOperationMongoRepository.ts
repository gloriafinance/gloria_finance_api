import {
  MongoRepository,
  MongoTransaction,
} from "@abejarano/ts-mongodb-criteria"
import type { Collection } from "mongodb"
import {
  McpExpenseOperation,
  McpExpenseOperationStatus,
} from "../../domain/McpExpenseOperation"
import type { IMcpExpenseOperationRepository } from "../../domain/interfaces/McpExpenseOperationRepository.interface"

export class McpExpenseOperationMongoRepository
  extends MongoRepository<McpExpenseOperation>
  implements IMcpExpenseOperationRepository
{
  private static instance: McpExpenseOperationMongoRepository

  private constructor() {
    super(McpExpenseOperation)
  }

  static getInstance(): McpExpenseOperationMongoRepository {
    if (!this.instance) {
      this.instance = new McpExpenseOperationMongoRepository()
    }
    return this.instance
  }

  // Criteria v2.3 offers upsert but not insert-only. The draft must never
  // overwrite another operation; a collision fails rather than replaces it.
  async create(operation: McpExpenseOperation): Promise<void> {
    const collection = await this.collection()
    const result = await collection.insertOne(operation.toPrimitives())
    operation.assignId(result.insertedId.toString())
  }

  async confirmPending(
    operation: McpExpenseOperation,
    confirmedAt: Date,
    transaction: MongoTransaction
  ): Promise<boolean> {
    const collection = await this.collection()
    const {
      operationId,
      userId,
      churchId,
      clientId,
      grantId,
      financialRecordId,
    } = operation.toPrimitives()
    const session = MongoTransaction.sessionFor(transaction)
    if (!session)
      throw new Error("Expense confirmation requires a Mongo transaction")
    const result = await collection.updateOne(
      {
        operationId,
        userId,
        churchId,
        clientId,
        grantId,
        status: McpExpenseOperationStatus.PENDING,
        expiresAt: { $gt: confirmedAt },
      },
      {
        $set: {
          status: McpExpenseOperationStatus.CONFIRMED,
          receipt: { financialRecordId, confirmedAt },
        },
      },
      { session }
    )
    return result.modifiedCount === 1
  }

  async cancelPending(
    operation: McpExpenseOperation,
    cancelledAt: Date
  ): Promise<boolean> {
    const collection = await this.collection()
    const { operationId, userId, churchId, clientId, grantId } =
      operation.toPrimitives()
    const result = await collection.updateOne(
      {
        operationId,
        userId,
        churchId,
        clientId,
        grantId,
        status: McpExpenseOperationStatus.PENDING,
        expiresAt: { $gt: cancelledAt },
      },
      { $set: { status: McpExpenseOperationStatus.CANCELLED } }
    )
    return result.modifiedCount === 1
  }

  async initializeIndexes(): Promise<void> {
    await this.ensureIndexesOnce()
  }

  protected async ensureIndexes(collection: Collection): Promise<void> {
    await collection.createIndex({ operationId: 1 }, { unique: true })
    await collection.createIndex({ financialRecordId: 1 }, { unique: true })
  }
}
