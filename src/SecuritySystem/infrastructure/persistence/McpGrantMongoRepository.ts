import {
  MongoRepository,
  MongoClientFactory,
  type MongoReadOptions,
} from "@abejarano/ts-mongodb-criteria"
import { MongoServerError, type Collection, type ClientSession } from "mongodb"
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

  static getInstance(): McpGrantMongoRepository {
    if (!this.instance) {
      this.instance = new McpGrantMongoRepository()
    }
    return this.instance
  }

  async provision(grant: McpGrant): Promise<void> {
    await insertPendingMcpGrant(
      await this.collection<McpGrantPrimitives>(),
      grant
    )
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
    const collection = await this.collection<McpGrantPrimitives>()
    const client = await MongoClientFactory.createClient()
    const session = client.startSession()
    try {
      await session.withTransaction(
        async () => {
          if (!(await activatePendingMcpGrant(collection, grant, session)))
            throw new McpAuthorizationError("MCP_GRANT_INVALID_STATE")
        },
        {
          readPreference: "primary",
          readConcern: { level: "snapshot" },
          writeConcern: GRANT_WRITE_OPTIONS.writeConcern,
          timeoutMS: 5000,
        }
      )
      return true
    } catch (error) {
      if (
        error instanceof McpAuthorizationError &&
        error.name === "MCP_GRANT_INVALID_STATE"
      )
        return false
      throw error
    } finally {
      await session.endSession()
    }
  }

  async revoke(grant: McpGrant): Promise<void> {
    const { grantId, userId, churchId, clientId } = grant.toPrimitives()
    const collection = await this.collection<McpGrantPrimitives>()
    if (!(await revokeLiveMcpGrant(collection, grant))) {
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

  /** Provision the existing indexes before accepting MCP interactions. */
  async initializeIndexes(): Promise<void> {
    await this.ensureIndexesOnce()
  }

  protected async ensureIndexes(collection: Collection): Promise<void> {
    await ensureMcpGrantIndexes(collection)
  }
}

export async function ensureMcpGrantIndexes(
  collection: Collection
): Promise<void> {
  await collection.createIndex(
    { grantId: 1 },
    { name: "idx_mcp_grant_id_unique", unique: true, ...GRANT_WRITE_OPTIONS }
  )
  await collection.createIndex(
    { userId: 1, churchId: 1, clientId: 1, status: 1 },
    {
      name: "idx_mcp_grant_live_binding_status_unique",
      unique: true,
      ...GRANT_WRITE_OPTIONS,
      partialFilterExpression: {
        status: { $in: [McpGrantStatus.PENDING, McpGrantStatus.ACTIVE] },
      },
    }
  )
  const indexes = await collection.listIndexes().toArray()
  if (
    indexes.some((index) => index.name === "idx_mcp_grant_live_binding_unique")
  )
    throw new Error("MCP grant reconsent index migration is required")
  await collection.createIndex(
    { userId: 1, status: 1, grantId: 1 },
    { name: "idx_mcp_grant_owner_active_cursor", ...GRANT_WRITE_OPTIONS }
  )
}

// Only these concrete CAS operations are reused in the native attempt/grant
// transaction. A transaction owns its write concern; standalone writes keep
// the existing majority+journal options.
export async function insertPendingMcpGrant(
  collection: Collection<McpGrantPrimitives>,
  grant: McpGrant,
  session?: ClientSession
): Promise<void> {
  const data = grant.toPrimitives()
  if (data.status !== McpGrantStatus.PENDING)
    throw new McpAuthorizationError("MCP_GRANT_INVALID_STATE")
  try {
    await collection.insertOne(
      data,
      session ? { session } : GRANT_WRITE_OPTIONS
    )
  } catch (error) {
    if (error instanceof MongoServerError && error.code === 11000)
      throw new McpAuthorizationError("MCP_GRANT_CONFLICT")
    throw error
  }
}

// Authorization is already approved for the exact PENDING generation. Both
// writes MUST be in the caller's transaction; false means the caller aborts.
export async function activatePendingMcpGrant(
  collection: Collection<McpGrantPrimitives>,
  grant: McpGrant,
  session: ClientSession
): Promise<boolean> {
  const { grantId, userId, churchId, clientId, status, scopes, updatedAt } =
    grant.toPrimitives()
  if (status !== McpGrantStatus.ACTIVE)
    throw new McpAuthorizationError("MCP_GRANT_INVALID_STATE")
  // The status-specific unique index allows at most one previous ACTIVE
  // grant for this exact binding; do not revoke a different tenant/client,
  // or any PENDING grant. Roll back this change if activation CAS fails.
  await collection.updateOne(
    { userId, churchId, clientId, status: McpGrantStatus.ACTIVE },
    { $set: { status: McpGrantStatus.REVOKED, updatedAt } },
    { session }
  )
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
    { session }
  )
  return result.modifiedCount === 1
}

export async function revokeLiveMcpGrant(
  collection: Collection<McpGrantPrimitives>,
  grant: McpGrant,
  session?: ClientSession
): Promise<boolean> {
  const { grantId, userId, churchId, clientId, status, updatedAt } =
    grant.toPrimitives()
  if (status !== McpGrantStatus.REVOKED)
    throw new McpAuthorizationError("MCP_GRANT_INVALID_STATE")
  const result = await collection.updateOne(
    {
      grantId,
      userId,
      churchId,
      clientId,
      status: { $in: [McpGrantStatus.PENDING, McpGrantStatus.ACTIVE] },
    },
    { $set: { status, updatedAt } },
    session ? { session } : GRANT_WRITE_OPTIONS
  )
  return result.modifiedCount === 1
}
