import {
  MongoRepository,
  type MongoReadOptions,
} from "@abejarano/ts-mongodb-criteria"
import { MongoServerError, type Collection } from "mongodb"
import {
  McpGrant,
  McpGrantStatus,
  type McpGrantPrimitives,
} from "../../domain/McpGrant"
import type { IMcpGrantRepository } from "../../domain/interfaces/McpGrantRepository.interface"
import { McpAuthorizationError } from "../../domain/exceptions/McpAuthorizationError"

// Keep the grant authority independent of the ERP connection's defaults.
const GRANT_WRITE_OPTIONS = {
  writeConcern: { w: "majority", journal: true, wtimeoutMS: 5000 },
} as const

export class McpGrantMongoRepository
  extends MongoRepository<McpGrant>
  implements IMcpGrantRepository
{
  private static instance: McpGrantMongoRepository

  private constructor() {
    super(McpGrant)
  }

  static getInstance(): IMcpGrantRepository {
    if (!this.instance) {
      this.instance = new McpGrantMongoRepository()
    }
    return this.instance
  }

  async provision(grant: McpGrant): Promise<void> {
    const data = grant.toPrimitives()
    if (data.status !== McpGrantStatus.PENDING) {
      throw new McpAuthorizationError("MCP_GRANT_INVALID_STATE")
    }
    const collection = await this.collection<McpGrantPrimitives>()
    try {
      await collection.insertOne(data, GRANT_WRITE_OPTIONS)
    } catch (error) {
      if (error instanceof MongoServerError && error.code === 11000) {
        throw new McpAuthorizationError("MCP_GRANT_CONFLICT")
      }
      throw error
    }
  }

  // The base one() cannot express primary/linearizable/timeout. Keep its
  // repository contract for the sole supported, immutable unique-key lookup.
  override async one(
    filter: object,
    options?: MongoReadOptions
  ): Promise<McpGrant | null> {
    if (
      options !== undefined ||
      typeof filter !== "object" ||
      filter === null ||
      Reflect.ownKeys(filter).length !== 1 ||
      !Object.hasOwn(filter, "grantId") ||
      !("grantId" in filter) ||
      typeof filter.grantId !== "string" ||
      filter.grantId.trim().length === 0
    ) {
      throw new McpAuthorizationError("MCP_INVALID_GRANT_INPUT")
    }
    const grantId = filter.grantId
    const collection = await this.collection<McpGrantPrimitives>()
    const document = await collection.findOne(
      { grantId },
      {
        readPreference: "primary",
        readConcern: { level: "linearizable" },
        maxTimeMS: 5000,
      }
    )
    if (!document) return null
    const grant = McpGrant.fromPrimitives(document)
    grant.assignId(document._id.toString())
    return grant
  }

  async activate(grant: McpGrant): Promise<boolean> {
    const { grantId, userId, churchId, clientId, status, scopes, updatedAt } =
      grant.toPrimitives()
    if (status !== McpGrantStatus.ACTIVE) {
      throw new McpAuthorizationError("MCP_GRANT_INVALID_STATE")
    }
    const collection = await this.collection<McpGrantPrimitives>()
    const result = await collection.updateOne(
      {
        grantId,
        userId,
        churchId,
        clientId,
        status: McpGrantStatus.PENDING,
        scopes: { $all: scopes },
      },
      { $set: { status, scopes, updatedAt } },
      GRANT_WRITE_OPTIONS
    )
    return result.modifiedCount === 1
  }

  async revoke(grant: McpGrant): Promise<void> {
    const { grantId, userId, churchId, clientId, status, updatedAt } =
      grant.toPrimitives()
    if (status !== McpGrantStatus.REVOKED) {
      throw new McpAuthorizationError("MCP_GRANT_INVALID_STATE")
    }
    const collection = await this.collection<McpGrantPrimitives>()
    const result = await collection.updateOne(
      {
        grantId,
        userId,
        churchId,
        clientId,
        status: { $in: [McpGrantStatus.PENDING, McpGrantStatus.ACTIVE] },
      },
      { $set: { status, updatedAt } },
      GRANT_WRITE_OPTIONS
    )
    if (result.modifiedCount === 0) {
      // A competing revoke may have changed the local primary but not yet
      // reached majority. Confirm the exact generation durably before
      // acknowledging an idempotent no-op.
      const current = await this.one({ grantId })
      if (
        !current ||
        !current.matches({ grantId, userId, churchId, clientId })
      ) {
        throw new McpAuthorizationError("MCP_INVALID_GRANT")
      }
      if (!current.isRevoked()) {
        throw new McpAuthorizationError("MCP_GRANT_INVALID_STATE")
      }
    }
  }

  protected async ensureIndexes(collection: Collection): Promise<void> {
    // Same definitions as the formal migration; fail closed if incompatible.
    await collection.createIndex(
      { grantId: 1 },
      { name: "idx_mcp_grant_id_unique", unique: true, ...GRANT_WRITE_OPTIONS }
    )
    await collection.createIndex(
      { userId: 1, churchId: 1, clientId: 1 },
      {
        name: "idx_mcp_grant_live_binding_unique",
        unique: true,
        ...GRANT_WRITE_OPTIONS,
        partialFilterExpression: {
          status: { $in: [McpGrantStatus.PENDING, McpGrantStatus.ACTIVE] },
        },
      }
    )
  }
}
