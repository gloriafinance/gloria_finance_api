import { MongoRepository } from "@abejarano/ts-mongodb-criteria"
import type { Collection } from "mongodb"
import type { McpGrantReference } from "../../domain/McpGrant"
import { McpAgendaOperation } from "../../domain/McpAgendaOperation"

export class McpAgendaOperationMongoRepository extends MongoRepository<McpAgendaOperation> {
  private static instance: McpAgendaOperationMongoRepository
  private constructor() {
    super(McpAgendaOperation)
  }
  static getInstance() {
    return (this.instance ??= new McpAgendaOperationMongoRepository())
  }
  async create(operation: McpAgendaOperation): Promise<void> {
    const collection = await this.collection()
    // Criteria has no insert-only or conditional atomic update API.
    await collection.insertOne(operation.toPrimitives())
  }
  async claim(
    reference: McpGrantReference,
    operationId: string,
    now: Date
  ): Promise<boolean> {
    const collection = await this.collection()
    const result = await collection.updateOne(
      { ...reference, operationId, status: "PENDING", expiresAt: { $gt: now } },
      { $set: { status: "CONFIRMING" }, $unset: { body: "", purgeAt: "" } }
    )
    return result.modifiedCount === 1
  }
  async complete(
    reference: McpGrantReference,
    operationId: string,
    scheduleId: string
  ): Promise<boolean> {
    const collection = await this.collection()
    const result = await collection.updateOne(
      { ...reference, operationId, status: "CONFIRMING" },
      { $set: { status: "CREATED", scheduleId } }
    )
    return result.modifiedCount === 1
  }
  async reject(
    reference: McpGrantReference,
    operationId: string
  ): Promise<boolean> {
    const collection = await this.collection()
    const result = await collection.updateOne(
      { ...reference, operationId, status: "CONFIRMING" },
      { $set: { status: "REJECTED" } }
    )
    return result.modifiedCount === 1
  }
  async initializeIndexes(): Promise<void> {
    await this.ensureIndexesOnce()
  }
  protected async ensureIndexes(collection: Collection): Promise<void> {
    await collection.createIndex({ operationId: 1 }, { unique: true })
    await collection.createIndex({ purgeAt: 1 }, { expireAfterSeconds: 0 })
  }
}
