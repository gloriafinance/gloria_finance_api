import {
  MongoClientFactory,
  MongoRepository,
  type MongoReadOptions,
} from "@abejarano/ts-mongodb-criteria"
import type { ClientSession, Collection } from "mongodb"
import {
  McpAuthorizationAttempt,
  McpAttemptStatus,
  type McpAuthorizationAttemptPrimitives,
} from "../../domain/McpAuthorizationAttempt"
import {
  McpGrant,
  type McpGrantPrimitives,
  McpGrantStatus,
} from "../../domain/McpGrant"
import type { IMcpAuthorizationAttemptRepository } from "../../domain/interfaces/McpAuthorizationAttemptRepository.interface"
import { McpAuthorizationError } from "../../domain/exceptions/McpAuthorizationError"
import {
  activatePendingMcpGrant,
  ensureMcpGrantIndexes,
  insertPendingMcpGrant,
  revokeLiveMcpGrant,
} from "./McpGrantMongoRepository"

const WRITE_OPTIONS = {
  writeConcern: { w: "majority", journal: true, wtimeoutMS: 5000 },
} as const

export class McpAuthorizationAttemptMongoRepository
  extends MongoRepository<McpAuthorizationAttempt>
  implements IMcpAuthorizationAttemptRepository
{
  private static instance: McpAuthorizationAttemptMongoRepository
  private constructor() {
    super(McpAuthorizationAttempt)
  }

  static getInstance(): McpAuthorizationAttemptMongoRepository {
    return (this.instance ??= new McpAuthorizationAttemptMongoRepository())
  }

  async start(attempt: McpAuthorizationAttempt): Promise<void> {
    await (
      await this.collection<McpAuthorizationAttemptPrimitives>()
    ).insertOne(attempt.toPrimitives(), WRITE_OPTIONS)
  }

  override async one(
    filter: object,
    options?: MongoReadOptions
  ): Promise<McpAuthorizationAttempt | null> {
    if (
      options !== undefined ||
      !filter ||
      typeof filter !== "object" ||
      Reflect.ownKeys(filter).length !== 1 ||
      !Object.hasOwn(filter, "attemptId") ||
      !("attemptId" in filter) ||
      typeof filter.attemptId !== "string" ||
      !filter.attemptId.trim()
    ) {
      throw new McpAuthorizationError("MCP_INVALID_GRANT_INPUT")
    }
    const collection =
      await this.collection<McpAuthorizationAttemptPrimitives>()
    const document = await collection.findOne(
      { attemptId: filter.attemptId },
      {
        readPreference: "primary",
        readConcern: { level: "linearizable" },
        maxTimeMS: 5000,
      }
    )
    if (!document) return null
    const { _id, ...primitives } = document
    const attempt = McpAuthorizationAttempt.fromPrimitives(primitives)
    attempt.assignId(_id.toString())
    return attempt
  }

  async bind(attempt: McpAuthorizationAttempt, grant: McpGrant): Promise<void> {
    const data = attempt.toPrimitives()
    if (!data.binding || !grant.matches(data.binding))
      throw new McpAuthorizationError("MCP_INVALID_GRANT")
    await this.transaction(async (attempts, grants, session) => {
      const result = await attempts.updateOne(
        {
          attemptId: data.attemptId,
          status: McpAttemptStatus.STARTED,
          expiresAt: { $gt: new Date() },
        },
        {
          $set: {
            status: McpAttemptStatus.BOUND,
            binding: data.binding,
            purgeAt: null,
          },
        },
        { session }
      )
      if (result.modifiedCount !== 1)
        throw new McpAuthorizationError("MCP_INVALID_GRANT")
      await insertPendingMcpGrant(grants, grant, session)
    })
  }

  async claim(attempt: McpAuthorizationAttempt): Promise<void> {
    const data = attempt.toPrimitives()
    const collection =
      await this.collection<McpAuthorizationAttemptPrimitives>()
    const result = await collection.updateOne(
      {
        attemptId: data.attemptId,
        status: McpAttemptStatus.BOUND,
        binding: data.binding,
        expiresAt: { $gt: new Date() },
      },
      {
        $set: {
          status: McpAttemptStatus.CLAIMED,
          consentedScopes: data.consentedScopes,
        },
      },
      WRITE_OPTIONS
    )
    if (result.modifiedCount !== 1)
      throw new McpAuthorizationError("MCP_INVALID_GRANT")
  }

  async complete(
    attempt: McpAuthorizationAttempt,
    grant: McpGrant
  ): Promise<boolean> {
    const data = attempt.toPrimitives()
    if (!data.binding || !grant.matches(data.binding))
      throw new McpAuthorizationError("MCP_INVALID_GRANT")
    await this.transaction(async (attempts, grants, session) => {
      const result = await attempts.updateOne(
        {
          attemptId: data.attemptId,
          status: McpAttemptStatus.CLAIMED,
          binding: data.binding,
          consentedScopes: data.consentedScopes,
          expiresAt: { $gt: new Date() },
        },
        { $set: { status: McpAttemptStatus.COMPLETED, purgeAt: data.purgeAt } },
        { session }
      )
      if (
        result.modifiedCount !== 1 ||
        !(await activatePendingMcpGrant(grants, grant, session))
      ) {
        throw new McpAuthorizationError("MCP_INVALID_GRANT")
      }
    })
    return true
  }

  async cancel(
    attempt: McpAuthorizationAttempt,
    expected: McpAttemptStatus,
    grant: McpGrant | null
  ): Promise<void> {
    const data = attempt.toPrimitives()
    const filter = {
      attemptId: data.attemptId,
      status: expected,
      binding: data.binding,
    }
    const update = {
      $set: { status: McpAttemptStatus.CANCELLED, purgeAt: data.purgeAt },
    }
    if (!data.binding && !grant) {
      const result = await (
        await this.collection<McpAuthorizationAttemptPrimitives>()
      ).updateOne(filter, update, WRITE_OPTIONS)
      if (result.modifiedCount !== 1)
        throw new McpAuthorizationError("MCP_INVALID_GRANT")
      return
    }
    if (!data.binding || !grant || !grant.matches(data.binding))
      throw new McpAuthorizationError("MCP_INVALID_GRANT")
    const binding = data.binding
    await this.transaction(async (attempts, grants, session) => {
      const result = await attempts.updateOne(filter, update, { session })
      if (result.modifiedCount !== 1)
        throw new McpAuthorizationError("MCP_INVALID_GRANT")
      if (!(await revokeLiveMcpGrant(grants, grant, session))) {
        const revoked = await grants.findOne(
          {
            grantId: binding.grantId,
            userId: binding.userId,
            churchId: binding.churchId,
            clientId: binding.clientId,
            status: McpGrantStatus.REVOKED,
          },
          { session }
        )
        if (!revoked) throw new McpAuthorizationError("MCP_INVALID_GRANT")
      }
    })
  }

  // MongoTransaction.run in criteria 2.3.0 inherits ERP URI concerns.
  // This sole cross-document invariant needs explicit transaction options.
  private async transaction(
    work: (
      attempts: Collection<McpAuthorizationAttemptPrimitives>,
      grants: Collection<McpGrantPrimitives>,
      session: ClientSession
    ) => Promise<void>
  ): Promise<void> {
    const attempts = await this.collection<McpAuthorizationAttemptPrimitives>()
    const client = await MongoClientFactory.createClient()
    const grants = client
      .db()
      .collection<McpGrantPrimitives>(McpGrant.collectionName())
    const session = client.startSession()
    try {
      await session.withTransaction(() => work(attempts, grants, session), {
        readPreference: "primary",
        readConcern: { level: "snapshot" },
        writeConcern: WRITE_OPTIONS.writeConcern,
        timeoutMS: 5000,
      })
    } finally {
      await session.endSession()
    }
  }

  /** Provision the existing indexes before accepting MCP interactions. */
  async initializeIndexes(): Promise<void> {
    await this.ensureIndexesOnce()
  }

  protected async ensureIndexes(collection: Collection): Promise<void> {
    const client = await MongoClientFactory.createClient()
    await ensureMcpGrantIndexes(
      client.db().collection(McpGrant.collectionName())
    )
    await collection.createIndex(
      { attemptId: 1 },
      { unique: true, name: "idx_mcp_attempt_id", ...WRITE_OPTIONS }
    )
    await collection.createIndex(
      {
        "binding.userId": 1,
        "binding.churchId": 1,
        clientId: 1,
        status: 1,
        expiresAt: 1,
      },
      { name: "idx_mcp_attempt_expiry_binding", ...WRITE_OPTIONS }
    )
    await collection.createIndex(
      { purgeAt: 1 },
      {
        expireAfterSeconds: 0,
        name: "idx_mcp_attempt_terminal_ttl",
        ...WRITE_OPTIONS,
      }
    )
  }
}
