import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  mock,
} from "bun:test"
import { randomUUID } from "node:crypto"
import { MongoClientFactory } from "@abejarano/ts-mongodb-criteria"
import type {
  Db,
  MongoClient,
  CommandStartedEvent,
  Filter,
  Document,
} from "mongodb"
import { Decimal128, Long } from "mongodb"
import { AvailabilityAccountMongoRepository } from "@/FinanceConfig/infrastructure/presistence/AvailabilityAccountMongoRepository"
import { SearchAvailabilityAccountByChurchId } from "@/FinanceConfig/applications/availabilityAccount/SearchAvailabilityAccountByChurchId"
import { AvailabilityAccount, AccountType } from "@/FinanceConfig/domain"
import { GenericException } from "@/Shared/domain"

const testMongoUri = process.env.MONGO_TEST_URI
const suite = testMongoUri ? describe : describe.skip
const migration =
  require("../../../migrations/20261228140000-normalize-availability-account-last-update.js") as {
    up(db: Db): Promise<void>
    down(): Promise<void>
  }
const churchId = "church-balances"
const other = "church-balances-other"
const legacy = new Date("2026-12-15T12:00:00.000Z")
const canonical = new Date("2026-12-01T10:00:00.000Z")

function account(id: string, extra: Record<string, unknown> = {}) {
  return {
    availabilityAccountId: id,
    churchId,
    accountName: "Synthetic " + id,
    active: true,
    accountType: AccountType.CASH,
    balance: 10.25,
    symbol: "R$",
    createdAt: new Date("2026-11-01T00:00:00.000Z"),
    source: { bankId: "synthetic-provider", name: "synthetic bank" },
    ...extra,
  }
}

suite(
  "Availability account timestamp and bounded reads on isolated MongoDB replica set",
  () => {
    let db: Db
    let client: MongoClient
    const previousUri = process.env.MONGO_URI
    const repository = AvailabilityAccountMongoRepository.getInstance()
    const useCase = new SearchAvailabilityAccountByChurchId(repository)

    beforeAll(async () => {
      const uri = new URL(testMongoUri!)
      uri.pathname = "/gloria_balance_test_" + randomUUID().replaceAll("-", "")
      uri.searchParams.set("readPreference", "primary")
      uri.searchParams.set("readConcernLevel", "majority")
      uri.searchParams.set("w", "majority")
      uri.searchParams.set("journal", "true")
      uri.searchParams.set("monitorCommands", "true")
      process.env.MONGO_URI = uri.toString()
      client = await MongoClientFactory.createClient()
      db = client.db()
      expect((await db.admin().command({ hello: 1 })).setName).toBeDefined()
    })

    beforeEach(async () => {
      await db.collection("availability_accounts").deleteMany({})
    })
    afterAll(async () => {
      if (db) await db.dropDatabase()
      await MongoClientFactory.closeClient()
      if (previousUri === undefined) delete process.env.MONGO_URI
      else process.env.MONGO_URI = previousUri
    })

    it("migrates legacy-only/null/conflict/canonical-only/neither without changing any unrelated field, and is idempotent", async () => {
      const collection = db.collection("availability_accounts")
      await collection.insertMany([
        account("legacy-only", { lastMove: legacy }),
        account("both", { lastMove: legacy, lastUpdate: canonical }),
        account("canonical-only", { lastUpdate: canonical }),
        account("canonical-null", { lastUpdate: null, lastMove: legacy }),
        account("neither"),
        account("legacy-null", { lastMove: null }),
        account("both-null", { lastMove: null, lastUpdate: null }),
      ])
      const before = await collection
        .find({})
        .sort({ availabilityAccountId: 1 })
        .toArray()
      await migration.up(db)
      const after = await collection
        .find({})
        .sort({ availabilityAccountId: 1 })
        .toArray()
      const expected = Object.fromEntries([
        ["legacy-only", legacy],
        ["both", canonical],
        ["canonical-only", canonical],
        ["canonical-null", legacy],
        ["neither", null],
        ["legacy-null", null],
        ["both-null", null],
      ])
      expect(after).toEqual(
        before.map(({ lastMove: _, lastUpdate: __, ...rest }) => ({
          ...rest,
          lastUpdate: expected[rest.availabilityAccountId],
        }))
      )
      expect(after.every((doc) => !Object.hasOwn(doc, "lastMove"))).toBe(true)
      await migration.up(db)
      expect(
        await collection.find({}).sort({ availabilityAccountId: 1 }).toArray()
      ).toEqual(after)
      await expect(migration.down()).rejects.toThrow("irreversible")
      const listed = await useCase.execute(churchId)
      expect(
        listed
          .find((a) => a.getAvailabilityAccountId() === "both")
          ?.getLastUpdate()
      ).toEqual(canonical)
      expect(
        listed
          .find((a) => a.getAvailabilityAccountId() === "neither")
          ?.getLastUpdate()
      ).toBeNull()
    })

    it("preflights every BSON timestamp and aborts without changing other documents", async () => {
      const collection = db.collection("availability_accounts")
      await collection.insertOne(account("valid", { lastMove: legacy }))
      for (const field of ["lastMove", "lastUpdate"]) {
        for (const value of [
          "2026-12-01T00:00:00Z",
          7,
          [legacy],
          true,
          { value: legacy },
        ]) {
          await collection.replaceOne(
            { availabilityAccountId: "bad" },
            account("bad", { [field]: value }),
            { upsert: true }
          )
          await expect(migration.up(db)).rejects.toThrow("migration aborted")
          expect(
            await collection.findOne({ availabilityAccountId: "valid" })
          ).toMatchObject({ lastMove: legacy })
          expect(
            Object.hasOwn(
              (await collection.findOne({ availabilityAccountId: "valid" }))!,
              "lastUpdate"
            )
          ).toBe(false)
          expect(
            (await collection.findOne({ availabilityAccountId: "bad" }))?.[
              field
            ]
          ).toEqual(value)
        }
      }
      // A BSON date outside the JS Date range is not a usable timestamp.
      await collection.updateOne({ availabilityAccountId: "bad" }, [
        { $set: { lastUpdate: { $toDate: Long.MAX_VALUE } } },
        { $unset: "lastMove" },
      ])
      await expect(migration.up(db)).rejects.toThrow("migration aborted")
      expect(
        await collection.findOne({ availabilityAccountId: "valid" })
      ).toMatchObject({ lastMove: legacy })
    })

    it("preserves a confirmed movement arriving after preflight and before the update pipeline", async () => {
      const collection = db.collection("availability_accounts")
      await collection.insertOne(account("race", { lastMove: legacy }))
      let intervened = false
      // Force the ordering deterministically; the intervening balance write and
      // the migration's preflight/update/verification all use actual MongoDB.
      const wrapped = {
        collection: () => ({
          findOne: collection.findOne.bind(collection),
          updateMany: async (
            filter: Filter<Document>,
            update: Document[],
            options: object
          ) => {
            await repository.adjustBalance({
              availabilityAccountId: "race",
              churchId,
              delta: 7.25,
              lastMove: canonical,
            })
            intervened = true
            return collection.updateMany(filter, update, options)
          },
        }),
      }
      await migration.up(wrapped as unknown as Db)
      expect(intervened).toBe(true)
      expect(
        await collection.findOne({ availabilityAccountId: "race" })
      ).toMatchObject({ balance: 17.5, lastUpdate: canonical })
      expect(
        Object.hasOwn(
          (await collection.findOne({ availabilityAccountId: "race" }))!,
          "lastMove"
        )
      ).toBe(false)
      expect((await useCase.execute(churchId))[0]?.getLastUpdate()).toEqual(
        canonical
      )
    })

    it("reads active accounts of the exact tenant and preserves currencies, current balances and canonical movement dates", async () => {
      const collection = db.collection("availability_accounts")
      await collection.insertMany([
        account("br", { lastUpdate: canonical, balance: 100.25 }),
        account("usd", {
          lastUpdate: null,
          balance: -30.5,
          symbol: "US$",
          accountType: AccountType.BANK,
        }),
        account("inactive", {
          active: false,
          balance: 999,
          lastUpdate: canonical,
        }),
        account("foreign", {
          churchId: other,
          balance: 888,
          lastUpdate: canonical,
        }),
      ])
      const commands: CommandStartedEvent[] = []
      const monitor = (entry: CommandStartedEvent) => {
        if (
          entry.commandName === "find" &&
          entry.command.find === "availability_accounts"
        )
          commands.push(entry)
      }
      client.on("commandStarted", monitor)
      let result
      try {
        result = await useCase.execute(churchId)
      } finally {
        client.off("commandStarted", monitor)
      }
      expect(commands).toHaveLength(1)
      expect(commands[0]?.command.filter).toEqual({ churchId, active: true })
      expect(commands[0]?.command.limit).toBe(1001)
      expect(commands[0]?.command.readConcern?.level).toBe("majority")
      expect(
        result.map((a) => ({
          name: a.getAccountName(),
          type: a.getType(),
          symbol: a.getSymbol(),
          balance: a.getBalance(),
          lastUpdate: a.getLastUpdate(),
        }))
      ).toEqual(
        expect.arrayContaining([
          {
            name: "Synthetic br",
            type: AccountType.CASH,
            symbol: "R$",
            balance: 100.25,
            lastUpdate: canonical,
          },
          {
            name: "Synthetic usd",
            type: AccountType.BANK,
            symbol: "US$",
            balance: -30.5,
            lastUpdate: null,
          },
        ])
      )
      expect(result).toHaveLength(2)
      expect(
        (await useCase.execute(other)).map((a) => a.getAvailabilityAccountId())
      ).toEqual(["foreign"])
      expect(await useCase.execute("missing")).toEqual([])
      // Concurrent applied movements both affect balance, and the current
      // canonical date is exactly one of the applied dates, not derived from max.
      await Promise.all([
        repository.adjustBalance({
          availabilityAccountId: "br",
          churchId,
          delta: 1.25,
          lastMove: legacy,
        }),
        repository.adjustBalance({
          availabilityAccountId: "br",
          churchId,
          delta: 2.5,
          lastMove: canonical,
        }),
      ])
      const concurrent = (await useCase.execute(churchId)).find(
        (a) => a.getAvailabilityAccountId() === "br"
      )!
      expect(concurrent.getBalance()).toBe(104)
      expect([legacy, canonical]).toContainEqual(concurrent.getLastUpdate())
      const backdated = new Date("2026-10-01T00:00:00.000Z")
      await repository.adjustBalance({
        availabilityAccountId: "br",
        churchId,
        delta: -4,
        lastMove: backdated,
      })
      const final = (await useCase.execute(churchId)).find(
        (a) => a.getAvailabilityAccountId() === "br"
      )!
      expect(final.getBalance()).toBe(100)
      expect(final.getLastUpdate()).toEqual(backdated)
      expect(
        (await collection.findOne({ availabilityAccountId: "br" }))?.lastUpdate
      ).toEqual(backdated)
      expect(await collection.listIndexes().toArray()).toContainEqual(
        expect.objectContaining({
          name: "idx_availability_church_active",
          key: { churchId: 1, active: 1, _id: -1 },
        })
      )
    })

    it("new account stores null rather than inventing a movement, and rejects invalid stored fields without fallback", async () => {
      const collection = db.collection("availability_accounts")
      const created = AvailabilityAccount.create(
        churchId,
        "Synthetic new",
        true,
        AccountType.WALLET,
        "R$",
        undefined,
        0.41
      )
      await repository.upsert(created)
      expect(created.getLastUpdate()).toBeNull()
      expect(
        (
          await collection.findOne({
            availabilityAccountId: created.getAvailabilityAccountId(),
          })
        )?.lastUpdate
      ).toBeNull()
      await collection.insertOne(account("invalid", { lastUpdate: canonical }))
      const original = account("invalid", { lastUpdate: canonical })
      for (const data of [
        { balance: null },
        { balance: "10.25" },
        { balance: NaN },
        { balance: Infinity },
        { balance: Decimal128.fromString("10.25") },
        { balance: Long.MAX_VALUE },
        { symbol: null },
        { symbol: "" },
        { symbol: " R$" },
        { accountName: " " },
        { accountType: "UNKNOWN" },
        { lastUpdate: "2026-12-01" },
        { lastUpdate: 5 },
        { churchId: [churchId] },
        { active: [true] },
      ]) {
        await collection.replaceOne(
          { availabilityAccountId: "invalid" },
          { ...original, ...data }
        )
        await expect(useCase.execute(churchId)).rejects.toBeInstanceOf(
          GenericException
        )
      }
      await collection.replaceOne(
        { availabilityAccountId: "invalid" },
        account("invalid", { lastMove: legacy })
      )
      await expect(useCase.execute(churchId)).rejects.toMatchObject({
        message: "Invalid availability account timestamp",
      })
    })

    it("returns the full 1000-account catalog or fails explicitly at the bound, never truncates", async () => {
      const collection = db.collection("availability_accounts")
      await collection.insertMany(
        Array.from({ length: 1000 }, (_, i) =>
          account("bound-" + i, { lastUpdate: null })
        )
      )
      expect(await useCase.execute(churchId)).toHaveLength(1000)
      await collection.insertOne(account("extra", { lastUpdate: null }))
      await expect(useCase.execute(churchId)).rejects.toMatchObject({
        message: "Availability account catalog exceeds the supported limit",
      })
    })

    it("REST uses auth tenant, denies mismatched/absent selector before DB, serializes only canonical timestamp field", async () => {
      await db
        .collection("availability_accounts")
        .insertMany([
          account("own", { lastUpdate: canonical }),
          account("unknown", { lastUpdate: null }),
          account("foreign", { churchId: other, lastUpdate: legacy }),
        ])
      const { AvailabilityAccountController } =
        await import("@/FinanceConfig/infrastructure/controllers/AvailabilityAccount.controller")
      const controller = new AvailabilityAccountController()
      const response = {
        status: mock(() => response),
        send: mock((_payload: unknown) => undefined),
      }
      const commands: CommandStartedEvent[] = []
      const monitor = (entry: CommandStartedEvent) => commands.push(entry)
      client.on("commandStarted", monitor)
      try {
        for (const requested of [other, undefined, ""]) {
          response.status.mockClear()
          await Reflect.apply(
            controller.listAvailabilityAccountByChurchId,
            controller,
            [requested, { auth: { churchId } }, response]
          )
          expect(response.status).toHaveBeenCalledWith(403)
        }
        await Reflect.apply(
          controller.listAvailabilityAccountByChurchId,
          controller,
          [churchId, { auth: {} }, response]
        )
        expect(commands).toHaveLength(0)
      } finally {
        client.off("commandStarted", monitor)
      }
      response.status.mockClear()
      response.send.mockClear()
      await Reflect.apply(
        controller.listAvailabilityAccountByChurchId,
        controller,
        [churchId, { auth: { churchId } }, response]
      )
      expect(response.status).toHaveBeenCalledWith(200)
      const wire = JSON.parse(JSON.stringify(response.send.mock.calls[0]?.[0]))
      expect(wire).toHaveLength(2)
      expect(wire).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            availabilityAccountId: "own",
            churchId,
            lastUpdate: canonical.toISOString(),
            source: { bankId: "synthetic-provider", name: "synthetic bank" },
          }),
          expect.objectContaining({
            availabilityAccountId: "unknown",
            churchId,
            lastUpdate: null,
          }),
        ])
      )
      expect(
        wire.every((row: Document) => !Object.hasOwn(row, "lastMove"))
      ).toBe(true)
    })
  }
)
