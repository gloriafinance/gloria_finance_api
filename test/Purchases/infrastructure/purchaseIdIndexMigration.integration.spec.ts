import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test"
import { MongoClient } from "mongodb"

const testMongoUri = process.env.MONGO_TEST_URI
const suite = testMongoUri ? describe : describe.skip
const migration =
  require("../../../migrations/20261216140000-add-purchase-id-unique-index.js") as {
    up: (db: ReturnType<MongoClient["db"]>) => Promise<void>
    down: (db: ReturnType<MongoClient["db"]>) => Promise<void>
  }

suite("Purchase identity index migration (MongoDB)", () => {
  let client: MongoClient
  let db: ReturnType<MongoClient["db"]>

  beforeAll(async () => {
    client = new MongoClient(testMongoUri!)
    await client.connect()
    db = client.db(`gloria_finance_purchase_index_${process.pid}`)
  })

  beforeEach(async () => {
    await db.dropDatabase()
  })

  afterAll(async () => {
    await db.dropDatabase()
    await client.close()
  })

  it("aborts before creating the index when historical purchase ids duplicate", async () => {
    const collection = db.collection("purchases")
    await collection.insertMany([
      { purchaseId: "urn:purchase:duplicate", churchId: "church-1" },
      { purchaseId: "urn:purchase:duplicate", churchId: "church-1" },
    ])

    await expect(migration.up(db)).rejects.toThrow("duplicate purchaseId")
    expect(await collection.countDocuments()).toBe(2)
    expect(
      (await collection.listIndexes().toArray()).some(
        (index) => index.name === "idx_purchaseId_unique"
      )
    ).toBe(false)
  })

  it("creates the unique index idempotently", async () => {
    const collection = db.collection("purchases")
    await collection.insertOne({
      purchaseId: "urn:purchase:one",
      churchId: "church-1",
    })

    await migration.up(db)
    await migration.up(db)

    const index = (await collection.listIndexes().toArray()).find(
      (value) => value.name === "idx_purchaseId_unique"
    )
    expect(index).toMatchObject({
      key: { purchaseId: 1 },
      unique: true,
    })

    await expect(
      collection.insertOne({
        purchaseId: "urn:purchase:one",
        churchId: "church-2",
      })
    ).rejects.toThrow()
  })

  it("creates and removes the index on a database without purchases", async () => {
    const collection = db.collection("purchases")

    await migration.up(db)
    await migration.up(db)

    expect(
      (await collection.listIndexes().toArray()).find(
        (value) => value.name === "idx_purchaseId_unique"
      )
    ).toMatchObject({
      key: { purchaseId: 1 },
      unique: true,
    })

    await migration.down(db)
    await migration.down(db)

    expect(
      (await collection.listIndexes().toArray()).some(
        (index) => index.name === "idx_purchaseId_unique"
      )
    ).toBe(false)
  })

  it("allows down on a database without purchases", async () => {
    await migration.down(db)
    await migration.down(db)
  })
})
