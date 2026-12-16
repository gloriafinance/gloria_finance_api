import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test"
import { MongoClient } from "mongodb"

const testMongoUri = process.env.MONGO_TEST_URI
const suite = testMongoUri ? describe : describe.skip

const migration =
  require("../../../migrations/20261216130000-repair-financial-master-unique-indexes.js") as {
    up: (
      db: ReturnType<MongoClient["db"]>,
      client: MongoClient
    ) => Promise<void>
  }

suite("Cost center master hotfix migration (MongoDB)", () => {
  let client: MongoClient
  let db: ReturnType<MongoClient["db"]>

  beforeAll(async () => {
    client = new MongoClient(testMongoUri!)
    await client.connect()
    db = client.db(`gloria_finance_hotfix_${process.pid}`)
  })

  beforeEach(async () => {
    await db.dropDatabase()
  })

  afterAll(async () => {
    await db.dropDatabase()
    await client.close()
  })

  function costCenterMaster(overrides: Record<string, unknown> = {}) {
    return {
      churchId: "church-1",
      costCenterMasterId: "11-2025-CC-001",
      costCenter: {
        costCenterId: "CC-001",
        costCenterName: "Ministry",
      },
      month: 11,
      year: 2025,
      total: 125.5,
      lastMove: new Date("2025-11-30T12:00:00.000Z"),
      symbol: "R$",
      ...overrides,
    }
  }

  it("removes equivalent string/number duplicates, keeps numeric periods, backs up, and is idempotent", async () => {
    const collection = db.collection("cost_centers_master")
    await collection.insertMany([
      costCenterMaster(),
      costCenterMaster({ month: "11", year: "2025" }),
    ])
    await db.collection("availability_accounts_master").insertOne({
      churchId: "church-1",
      availabilityAccountMasterId: "11-2025-account-1",
      month: "11",
      year: "2025",
      totalInput: 0,
      totalOutput: 10,
    })

    await migration.up(db, client)

    expect(await collection.countDocuments()).toBe(1)
    expect(await collection.findOne({})).toMatchObject({
      month: 11,
      year: 2025,
    })
    expect(
      await db
        .collection("cost_centers_master_migration_backup")
        .countDocuments()
    ).toBe(1)
    expect(
      await db.collection("availability_accounts_master").findOne({})
    ).toMatchObject({
      availabilityAccountMasterId: "11-2025-account-1",
      month: 11,
      year: 2025,
    })

    await migration.up(db, client)

    expect(await collection.countDocuments()).toBe(1)
    expect(
      await db
        .collection("cost_centers_master_migration_backup")
        .countDocuments()
    ).toBe(1)
  })

  it("aborts before deletion when duplicate financial information differs", async () => {
    const collection = db.collection("cost_centers_master")
    await collection.insertMany([
      costCenterMaster(),
      costCenterMaster({ total: 126 }),
    ])

    await expect(migration.up(db, client)).rejects.toThrow(
      "financial information differs"
    )

    expect(await collection.countDocuments()).toBe(2)
    expect(
      await db
        .listCollections({ name: "cost_centers_master_migration_backup" })
        .hasNext()
    ).toBe(false)
  })

  it("allows the same master identifier in different churches and rejects it within one church", async () => {
    const collection = db.collection("cost_centers_master")
    await collection.insertMany([
      costCenterMaster({ churchId: "church-a" }),
      costCenterMaster({ churchId: "church-b" }),
    ])

    await migration.up(db, client)

    const indexes = await collection.listIndexes().toArray()
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "idx_cost_center_master_id_unique",
          key: { churchId: 1, costCenterMasterId: 1 },
          unique: true,
        }),
      ])
    )
    expect(await collection.countDocuments()).toBe(2)

    await expect(
      collection.insertOne(costCenterMaster({ churchId: "church-a" }))
    ).rejects.toThrow()
  })

  it("repairs a database where the original migration was already recorded", async () => {
    const collection = db.collection("cost_centers_master")
    await collection.insertOne(costCenterMaster())
    await collection.createIndex(
      { costCenterMasterId: 1 },
      {
        unique: true,
        name: "idx_cost_center_master_id_unique",
        partialFilterExpression: {
          costCenterMasterId: { $exists: true },
        },
      }
    )

    await migration.up(db, client)

    const indexes = await collection.listIndexes().toArray()
    expect(indexes).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: { costCenterMasterId: 1 } }),
      ])
    )
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: { churchId: 1, costCenterMasterId: 1 },
          unique: true,
        }),
      ])
    )
  })
})
