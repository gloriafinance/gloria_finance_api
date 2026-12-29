import { MongoRepository } from "@abejarano/ts-mongodb-criteria"
import type { Collection } from "mongodb"
import {
  McpPurchaseOperation,
  McpPurchaseOperationStatus,
} from "../../domain/McpPurchaseOperation"
import type { IMcpPurchaseOperationRepository } from "../../domain/interfaces/McpPurchaseOperationRepository.interface"

export class McpPurchaseOperationMongoRepository
  extends MongoRepository<McpPurchaseOperation>
  implements IMcpPurchaseOperationRepository
{
  private static instance: McpPurchaseOperationMongoRepository

  private constructor() {
    super(McpPurchaseOperation)
  }

  static getInstance(): McpPurchaseOperationMongoRepository {
    if (!this.instance) {
      this.instance = new McpPurchaseOperationMongoRepository()
    }
    return this.instance
  }

  // Criteria v2.3 offers upsert but not insert-only. The draft must never
  // overwrite another operation; a collision fails rather than replaces it.
  async create(operation: McpPurchaseOperation): Promise<void> {
    const collection = await this.collection()
    const result = await collection.insertOne(operation.toPrimitives())
    operation.assignId(result.insertedId.toString())
  }

  async beginConfirmation(
    operation: McpPurchaseOperation,
    invoice: string,
    now: Date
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
        status: McpPurchaseOperationStatus.PENDING,
        expiresAt: { $gt: now },
      },
      { $set: { status: McpPurchaseOperationStatus.CONFIRMING, invoice } }
    )
    return result.modifiedCount === 1
  }

  async completeConfirmation(
    operation: McpPurchaseOperation,
    confirmedAt: Date,
    purchaseId: string,
    invoice: string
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
        status: McpPurchaseOperationStatus.CONFIRMING,
        invoice,
      },
      {
        $set: {
          status: McpPurchaseOperationStatus.CONFIRMED,
          receipt: { purchaseId, invoice, confirmedAt },
        },
        $unset: { invoice: "" },
      }
    )
    return result.modifiedCount === 1
  }

  async cancelPending(
    operation: McpPurchaseOperation,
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
        status: McpPurchaseOperationStatus.PENDING,
        expiresAt: { $gt: cancelledAt },
      },
      { $set: { status: McpPurchaseOperationStatus.CANCELLED } }
    )
    return result.modifiedCount === 1
  }

  async initializeIndexes(): Promise<void> {
    await this.ensureIndexesOnce()
  }

  protected async ensureIndexes(collection: Collection): Promise<void> {
    await collection.createIndex({ operationId: 1 }, { unique: true })
  }
}
