import { MongoRepository } from "@abejarano/ts-mongodb-criteria"
import type { Collection } from "mongodb"
import { McpIncomeOperation } from "../../domain/McpIncomeOperation"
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

  async initializeIndexes(): Promise<void> {
    await this.ensureIndexesOnce()
  }

  protected async ensureIndexes(collection: Collection): Promise<void> {
    await collection.createIndex({ operationId: 1 }, { unique: true })
    await collection.createIndex({ financialRecordId: 1 }, { unique: true })
  }
}
