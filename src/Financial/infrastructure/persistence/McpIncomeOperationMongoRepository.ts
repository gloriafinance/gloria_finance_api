import {
  MongoRepository,
  MongoTransaction,
} from "@abejarano/ts-mongodb-criteria"
import type { Collection } from "mongodb"
import {
  McpIncomeOperation,
  McpIncomeOperationStatus,
} from "../../domain/McpIncomeOperation"
import type { IMcpIncomeOperationRepository } from "../../domain/interfaces/McpIncomeOperationRepository.interface"

export class McpIncomeOperationMongoRepository
  extends MongoRepository<McpIncomeOperation>
  implements IMcpIncomeOperationRepository
{
  private static instance: McpIncomeOperationMongoRepository

  private constructor() {
    super(McpIncomeOperation)
  }

  static getInstance(): McpIncomeOperationMongoRepository {
    if (!this.instance) {
      this.instance = new McpIncomeOperationMongoRepository()
    }
    return this.instance
  }

  // Criteria v2.3 offers upsert but not insert-only. The draft must never
  // overwrite another operation; a collision fails rather than replaces it.
  async create(operation: McpIncomeOperation): Promise<void> {
    const collection = await this.collection()
    const result = await collection.insertOne(operation.toPrimitives())
    operation.assignId(result.insertedId.toString())
  }

  async confirmPending(
    operation: McpIncomeOperation,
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
      throw new Error("Income confirmation requires a Mongo transaction")
    const result = await collection.updateOne(
      {
        operationId,
        userId,
        churchId,
        clientId,
        grantId,
        status: McpIncomeOperationStatus.PENDING,
        expiresAt: { $gt: confirmedAt },
      },
      {
        $set: {
          status: McpIncomeOperationStatus.CONFIRMED,
          receipt: { financialRecordId, confirmedAt },
        },
      },
      { session }
    )
    return result.modifiedCount === 1
  }

  async cancelPending(
    operation: McpIncomeOperation,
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
        status: McpIncomeOperationStatus.PENDING,
        expiresAt: { $gt: cancelledAt },
      },
      { $set: { status: McpIncomeOperationStatus.CANCELLED } }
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
