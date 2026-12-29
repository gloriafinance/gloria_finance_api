import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test"
import { randomUUID } from "node:crypto"
import { MongoClientFactory } from "@abejarano/ts-mongodb-criteria"
import type { Db, CommandStartedEvent, MongoClient } from "mongodb"
import {
  McpGrant,
  McpGrantStatus,
  type McpGrantPrimitives,
} from "@/SecuritySystem/domain/McpGrant"
import { McpGrantMongoRepository } from "@/SecuritySystem/infrastructure/persistence/McpGrantMongoRepository"
import { UserMongoRepository } from "@/SecuritySystem/infrastructure/persistence/UserMongoRepository"
import { ChurchMongoRepository } from "@/Church/infrastructure/persistence/ChurchMongoRepository"
import { User } from "@/SecuritySystem/domain/User"
import { Church } from "@/Church/domain/Church"
import { ChurchStatus } from "@/Church/domain/enums/ChurchStatus.enum"
import { ResolveMcpIdentity } from "@/SecuritySystem/applications/mcp/ResolveMcpIdentity"

const testMongoUri = process.env.MONGO_TEST_URI
const suite = testMongoUri ? describe : describe.skip
const migration =
  require("../../../migrations/20261228120000-add-mcp-grant-unique-indexes.js") as {
    up: (db: Db) => Promise<void>
    down: (db: Db) => Promise<void>
  }

const reconsentMigration =
  require("../../../migrations/20261229163000-split-mcp-grant-live-binding-index.js") as {
    up: (db: Db) => Promise<void>
    down: (db: Db) => Promise<void>
  }
const binding = { userId: "user-1", churchId: "church-1", clientId: "client-1" }
const scopes = ["context:read", "other:read"]
const repo = McpGrantMongoRepository.getInstance()

suite("MCP grant persistence on an isolated MongoDB replica set", () => {
  let db: Db
  let client: MongoClient
  const previousUri = process.env.MONGO_URI

  beforeAll(async () => {
    // The repository uses the default DB from MongoClientFactory. Never use
    // the database name supplied in the test URI; create a unique test DB.
    const uri = new URL(testMongoUri!)
    uri.pathname = "/gloria_mcp_grant_test_" + randomUUID().replaceAll("-", "")
    // Prove grant-specific options override weaker defaults of the ERP URI.
    uri.searchParams.set("w", "1")
    uri.searchParams.set("readPreference", "secondaryPreferred")
    uri.searchParams.set("monitorCommands", "true")
    process.env.MONGO_URI = uri.toString()
    client = await MongoClientFactory.createClient()
    db = client.db()
    const hello = await db.admin().command({ hello: 1 })
    expect(hello.setName).toBeDefined()
    await migration.up(db)
    await reconsentMigration.up(db)
  })

  beforeEach(async () => {
    await db.collection(McpGrant.collectionName()).deleteMany({})
  })

  afterAll(async () => {
    if (db) await db.dropDatabase()
    await MongoClientFactory.closeClient()
    if (previousUri === undefined) delete process.env.MONGO_URI
    else process.env.MONGO_URI = previousUri
  })

  it("installs both indexes idempotently and the real repository accepts them", async () => {
    await reconsentMigration.down(db)
    const old = McpGrant.create(binding, scopes)
    old.activate(scopes)
    await db.collection(McpGrant.collectionName()).insertOne(old.toPrimitives())
    const before = await db
      .collection(McpGrant.collectionName())
      .findOne({ grantId: old.toPrimitives().grantId })
    await reconsentMigration.up(db)
    await reconsentMigration.up(db)
    expect(
      await db
        .collection(McpGrant.collectionName())
        .findOne({ grantId: old.toPrimitives().grantId })
    ).toEqual(before)
    const collection = db.collection<McpGrantPrimitives>(
      McpGrant.collectionName()
    )
    const indexes = await collection.listIndexes().toArray()
    expect(indexes).toContainEqual(
      expect.objectContaining({
        name: "idx_mcp_grant_id_unique",
        key: { grantId: 1 },
        unique: true,
      })
    )
    expect(indexes).toContainEqual(
      expect.objectContaining({
        name: "idx_mcp_grant_live_binding_status_unique",
        key: { userId: 1, churchId: 1, clientId: 1, status: 1 },
        unique: true,
        partialFilterExpression: {
          status: { $in: [McpGrantStatus.PENDING, McpGrantStatus.ACTIVE] },
        },
      })
    )
    expect(
      indexes.some(
        (index) => index.name === "idx_mcp_grant_live_binding_unique"
      )
    ).toBe(false)
    const grant = McpGrant.create(binding, scopes)
    await repo.provision(grant)
    await repo.initializeIndexes()
    // A rollback cannot install the stricter old index while both states coexist.
    await expect(reconsentMigration.down(db)).rejects.toMatchObject({
      code: 11000,
    })
    expect(
      (await collection.listIndexes().toArray()).some(
        (index) => index.name === "idx_mcp_grant_live_binding_status_unique"
      )
    ).toBe(true)
    expect(await collection.listIndexes().toArray()).toContainEqual(
      expect.objectContaining({
        name: "idx_mcp_grant_owner_active_cursor",
        key: { userId: 1, status: 1, grantId: 1 },
      })
    )
    await expect(
      collection.insertOne({ ...grant.toPrimitives(), clientId: "other" })
    ).rejects.toMatchObject({ code: 11000 })
  })

  it("uses the exact one() contract, returns null for absence, rejects arbitrary filters/options", async () => {
    const grant = McpGrant.create(binding, scopes)
    const { grantId } = grant.toPrimitives()
    expect(await repo.one({ grantId })).toBeNull()
    await repo.provision(grant)
    const persisted = await repo.one({ grantId })
    expect(persisted?.toPrimitives()).toEqual(grant.toPrimitives())
    expect(persisted?.getId()).toBeDefined()
    const arbitraryFilters = [
      null,
      "not-an-object",
      {},
      { userId: binding.userId },
      { grantId: "", churchId: binding.churchId },
      { grantId, churchId: binding.churchId },
      { grantId: { $ne: null } },
      { grantId: " " },
    ]
    // Exercise the implementation's runtime boundary; public TS contract only
    // accepts { grantId: string } and exposes no options argument.
    for (const filter of arbitraryFilters) {
      await expect(
        Reflect.apply(repo.one, repo, [filter])
      ).rejects.toMatchObject({ name: "MCP_INVALID_GRANT_INPUT" })
    }
    await expect(
      Reflect.apply(repo.one, repo, [{ grantId }, {}])
    ).rejects.toMatchObject({ name: "MCP_INVALID_GRANT_INPUT" })
  })

  it("hydrates identity from one() on the real existing user and church repositories", async () => {
    const user = User.fromPrimitives({
      userId: binding.userId,
      churchId: binding.churchId,
      name: "Synthetic actor",
      isActive: true,
      isSuperUser: false,
    })
    const church = Church.fromPrimitives({
      churchId: binding.churchId,
      status: ChurchStatus.ACTIVE,
    })
    await db.collection(User.collectionName()).insertOne(user.toPrimitives())
    await db
      .collection(Church.collectionName())
      .insertOne(church.toPrimitives())
    const identity = new ResolveMcpIdentity(
      UserMongoRepository.getInstance(),
      ChurchMongoRepository.getInstance()
    )
    expect(await identity.execute(binding.userId)).toEqual({
      userId: binding.userId,
      churchId: binding.churchId,
      name: "Synthetic actor",
    })
    await db
      .collection(User.collectionName())
      .updateOne({ userId: binding.userId }, { $set: { isActive: false } })
    await expect(identity.execute(binding.userId)).rejects.toMatchObject({
      name: "MCP_IDENTITY_NOT_ALLOWED",
    })
  })

  it("uses journaled majority writes and primary linearizable lookup with a time bound", async () => {
    const commands: CommandStartedEvent[] = []
    const capture = (event: CommandStartedEvent) => {
      if (["insert", "update", "find"].includes(event.commandName)) {
        const collection = event.command[event.commandName]
        if (collection === McpGrant.collectionName()) commands.push(event)
      } else if (event.commandName === "commitTransaction") commands.push(event)
    }
    client.on("commandStarted", capture)
    try {
      const grant = McpGrant.create(binding, scopes)
      await repo.provision(grant)
      grant.activate([scopes[0]!])
      expect(await repo.activate(grant)).toBe(true)
      grant.revoke()
      await repo.revoke(grant)
      expect(
        (
          await repo.one({ grantId: grant.toPrimitives().grantId })
        )?.toPrimitives().status
      ).toBe(McpGrantStatus.REVOKED)
    } finally {
      client.off("commandStarted", capture)
    }

    const writes = commands.filter((event) =>
      ["insert", "update"].includes(event.commandName)
    )
    expect(writes).toHaveLength(4)
    expect(
      writes.filter((write) => write.command.autocommit === false)
    ).toHaveLength(2)
    const standalone = writes.filter(
      (write) => write.command.autocommit !== false
    )
    expect(standalone).toHaveLength(2)
    for (const write of standalone) {
      expect(write.command.writeConcern).toMatchObject({
        w: "majority",
        j: true,
        wtimeout: 5000,
      })
    }
    // The Node MongoDB driver's commitTransaction strips wire wtimeout when
    // CSOT timeoutMS is set (sessions.ts); majority+journal must still hold.
    // The synthetic transaction-adapter test checks the 5000ms invocation.
    const commits = commands.filter(
      (event) => event.commandName === "commitTransaction"
    )
    expect(commits).toHaveLength(1)
    expect(commits[0]?.command.writeConcern).toMatchObject({
      w: "majority",
      j: true,
    })
    const read = commands.find((event) => event.commandName === "find")
    expect(read?.command.readConcern).toEqual({ level: "linearizable" })
    expect(read?.command.maxTimeMS).toBe(5000)
    // The driver omits the default primary preference from the wire command.
    expect(read?.command.$readPreference?.mode ?? "primary").toBe("primary")
  })

  it("allows only one concurrent usable generation and independent tenant/client bindings", async () => {
    const contenders = Array.from({ length: 12 }, () =>
      McpGrant.create(binding, scopes)
    )
    const results = await Promise.allSettled(
      contenders.map((grant) => repo.provision(grant))
    )
    expect(
      results.filter((result) => result.status === "fulfilled")
    ).toHaveLength(1)
    const rejected = results.filter((result) => result.status === "rejected")
    expect(rejected).toHaveLength(11)
    expect(
      rejected.every((result) => result.reason.name === "MCP_GRANT_CONFLICT")
    ).toBe(true)
    await repo.provision(
      McpGrant.create({ ...binding, clientId: "client-2" }, scopes)
    )
    await repo.provision(
      McpGrant.create({ ...binding, churchId: "church-2" }, scopes)
    )
    expect(
      await db.collection(McpGrant.collectionName()).countDocuments()
    ).toBe(3)
  })

  it("allows only one activation CAS, rejects scope expansion even at persistence", async () => {
    const pending = McpGrant.create(binding, scopes)
    await repo.provision(pending)
    const record = pending.toPrimitives()
    const forged = McpGrant.fromPrimitives({
      ...record,
      status: McpGrantStatus.ACTIVE,
      scopes: ["not-requested"],
    })
    expect(await repo.activate(forged)).toBe(false)
    const first = McpGrant.fromPrimitives(record)
    const second = McpGrant.fromPrimitives(record)
    first.activate([scopes[0]!])
    second.activate([scopes[1]!])
    const results = await Promise.all([
      repo.activate(first),
      repo.activate(second),
    ])
    expect(results.filter(Boolean)).toHaveLength(1)
    const persisted = (await repo.one({
      grantId: record.grantId,
    }))!.toPrimitives()
    expect(persisted.status).toBe(McpGrantStatus.ACTIVE)
    expect(persisted.scopes).toEqual(results[0] ? [scopes[0]] : [scopes[1]])
    const next = McpGrant.create(binding, scopes)
    await repo.provision(next)
    expect((await repo.one({ grantId: record.grantId }))?.isActive()).toBe(true)
    await expect(
      repo.provision(McpGrant.create(binding, scopes))
    ).rejects.toMatchObject({ name: "MCP_GRANT_CONFLICT" })
    // Real Mongo transaction must be able to release the old ACTIVE index key
    // and activate the waiting generation atomically, with no duplicate usable grant.
    const cancelled = next
    cancelled.revoke()
    await repo.revoke(cancelled)
    expect((await repo.one({ grantId: record.grantId }))?.isActive()).toBe(true)
    const replacement = McpGrant.create(binding, scopes)
    await repo.provision(replacement)
    replacement.activate([scopes[1]!])
    expect(await repo.activate(replacement)).toBe(true)
    expect((await repo.one({ grantId: record.grantId }))?.isRevoked()).toBe(
      true
    )
    expect(
      (
        await repo.one({ grantId: replacement.toPrimitives().grantId })
      )?.isActive()
    ).toBe(true)
    expect(
      await db
        .collection(McpGrant.collectionName())
        .countDocuments({ ...binding, status: McpGrantStatus.ACTIVE })
    ).toBe(1)
  })

  it("acknowledges a revoke no-op only after confirming the exact durable revoked generation", async () => {
    const original = McpGrant.create(binding, scopes)
    await repo.provision(original)
    const record = original.toPrimitives()
    original.revoke()
    await repo.revoke(original)

    const reads: CommandStartedEvent[] = []
    const capture = (event: CommandStartedEvent) => {
      if (
        event.commandName === "find" &&
        event.command.find === McpGrant.collectionName()
      ) {
        reads.push(event)
      }
    }
    client.on("commandStarted", capture)
    try {
      await repo.revoke(original)
    } finally {
      client.off("commandStarted", capture)
    }
    expect(reads).toHaveLength(1)
    expect(reads[0]?.command.filter).toEqual({ grantId: record.grantId })
    expect(reads[0]?.command.readConcern).toEqual({ level: "linearizable" })

    const missing = McpGrant.create(binding, scopes)
    missing.revoke()
    await expect(repo.revoke(missing)).rejects.toMatchObject({
      name: "MCP_INVALID_GRANT",
    })
    const wrongBinding = McpGrant.fromPrimitives({
      ...original.toPrimitives(),
      clientId: "other-client",
    })
    await expect(repo.revoke(wrongBinding)).rejects.toMatchObject({
      name: "MCP_INVALID_GRANT",
    })

    // An unexpected stored state must not be acknowledged as revocation.
    // Insert directly to exercise the persistence invariant independently.
    const corrupted = McpGrant.create({ ...binding, clientId: "other" }, scopes)
    await repo.provision(corrupted)
    const corruptedRecord = corrupted.toPrimitives()
    await db
      .collection(McpGrant.collectionName())
      .updateOne(
        { grantId: corruptedRecord.grantId },
        { $set: { status: "UNKNOWN" } }
      )
    corrupted.revoke()
    await expect(repo.revoke(corrupted)).rejects.toMatchObject({
      name: "MCP_GRANT_INVALID_STATE",
    })
  })

  it("revocation wins eventual state in a revoke-vs-activate race, and stale CAS never revives it", async () => {
    const pending = McpGrant.create(binding, scopes)
    await repo.provision(pending)
    const record = pending.toPrimitives()
    const consent = McpGrant.fromPrimitives(record)
    consent.activate([scopes[0]!])
    const revoked = McpGrant.fromPrimitives(record)
    revoked.revoke()
    await Promise.all([repo.activate(consent), repo.revoke(revoked)])
    expect(
      (await repo.one({ grantId: record.grantId }))!.toPrimitives().status
    ).toBe(McpGrantStatus.REVOKED)
    expect(await repo.activate(consent)).toBe(false)
    const fresh = McpGrant.create(binding, scopes)
    await repo.provision(fresh)
    fresh.activate([scopes[0]!])
    expect(await repo.activate(fresh)).toBe(true)
    await repo.revoke(revoked)
    expect(await repo.activate(consent)).toBe(false)
    expect(
      (await repo.one({ grantId: fresh.toPrimitives().grantId }))!.isActive()
    ).toBe(true)
    expect(fresh.toPrimitives().grantId).not.toBe(record.grantId)
  })
})
