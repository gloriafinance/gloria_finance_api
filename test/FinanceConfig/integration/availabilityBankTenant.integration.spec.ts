import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  spyOn,
} from "bun:test"
import { AvailabilityAccountController } from "@/FinanceConfig/infrastructure/controllers/AvailabilityAccount.controller"
import { Bank, TypeBankAccount } from "@/Banking/domain"
import { Church } from "@/Church/domain"
import { Provider } from "@/Banking/domain/enums/Provider.enum"
import { CreateAvailabilityAccountSubscriber } from "@/FinanceConfig/infrastructure/subscribers/CreateAvailabilityAccount.subscriber"
import { CreateAvailabilityAccountDomainEvent } from "@/Banking/domain/events/CreateAvailabilityAccount.event"
import { AccountType } from "@/FinanceConfig/domain"
import { randomUUID } from "node:crypto"
import jwt from "jsonwebtoken"
import { MongoClientFactory } from "@abejarano/ts-mongodb-criteria"
import type { Db } from "mongodb"
import { BunAdapter, ControllersModule } from "bun-platform-kit"
import { FinancialRecordController } from "@/Financial/infrastructure/http/controllers/FinancialRecord.controller"
import { StorageProviderService } from "@/Shared/infrastructure/services/StorageProvider.service"
import { QueueService } from "@/package/queue/infrastructure/QueueService"
import { FinanceRecordMongoRepository } from "@/Financial/infrastructure/persistence/FinanceRecordMongoRepository"
import { AvailabilityAccountMasterMongoRepository } from "@/Financial/infrastructure/persistence/AvailabilityAccountMasterMongoRepository"
import { CostCenterMasterMongoRepository } from "@/Financial/infrastructure/persistence/CostCenterMasterMongoRepository"
import { FinancialYearMongoRepository } from "@/ConsolidatedFinancial/infrastructure"
import { AvailabilityAccountMongoRepository } from "@/FinanceConfig/infrastructure/presistence/AvailabilityAccountMongoRepository"

const testUri = process.env.MONGO_TEST_URI
const suite =
  testUri && process.env.AVAILABILITY_BANK_HTTP_TEST === "1"
    ? describe
    : describe.skip
const churchA = "urn:church:synthetic-bank-a",
  churchB = "urn:church:synthetic-bank-b"
const accountA = "synthetic-account-a",
  accountB = "synthetic-account-b"
const conceptA = "synthetic-income-a"
const actor = "Synthetic Treasurer"
const userId = "synthetic-treasurer-" + randomUUID()
const route = "/api/v1/finance/financial-record"
const valid = {
  financialConceptId: conceptA,
  availabilityAccountId: accountA,
  amount: 25.25,
  date: "2026-12-15",
  description: "Synthetic offering",
}

function concept() {
  return {
    churchId: churchA,
    financialConceptId: conceptA,
    name: "Synthetic concept",
    description: "",
    active: true,
    type: "INCOME",
    statementCategory: "REVENUE",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    affectsCashFlow: true,
    affectsResult: true,
    affectsBalance: false,
    isOperational: true,
  }
}

suite("Availability BANK tenant HTTP on isolated Mongo replica set", () => {
  let db: Db,
    server: { close(): void },
    origin: string,
    token: string,
    noPermissionToken: string
  let bankA: Bank, bankB: Bank
  let uploads = 0
  const previousUri = process.env.MONGO_URI,
    previousSecret = process.env.JWT_SECRET
  const secret = randomUUID() + randomUUID()
  beforeAll(async () => {
    const uri = new URL(testUri!)
    if (uri.hostname !== "127.0.0.1")
      throw new Error("Synthetic loopback Mongo required")
    uri.pathname =
      "/gloria_availability_bank_" + randomUUID().replaceAll("-", "")
    uri.searchParams.set("readPreference", "primary")
    uri.searchParams.set("readConcernLevel", "majority")
    uri.searchParams.set("w", "majority")
    process.env.MONGO_URI = uri.href
    process.env.JWT_SECRET = secret
    const client = await MongoClientFactory.createClient()
    db = client.db()
    expect((await db.admin().command({ hello: 1 })).setName).toBeDefined()
    await FinanceRecordMongoRepository.getInstance().one({
      financialRecordId: "fixture-index-init",
    })
    await AvailabilityAccountMasterMongoRepository.getInstance().one({
      availabilityAccountMasterId: "fixture-index-init",
    })
    await CostCenterMasterMongoRepository.getInstance().one({
      costCenterMasterId: "fixture-index-init",
    })
    await FinancialYearMongoRepository.getInstance().one({
      financialMonthId: "fixture-index-init",
    })
    await AvailabilityAccountMongoRepository.getInstance().one({
      availabilityAccountId: "fixture-index-init",
    })
    const payload = {
      userId,
      churchId: churchA,
      name: actor,
      email: "synthetic@example.invalid",
      isSuperUser: false,
      isSuperuser: false,
      lang: "es",
      symbolFormatMoney: "R$",
    }
    token = jwt.sign(payload, secret)
    noPermissionToken = jwt.sign(
      { ...payload, userId: "unassigned-" + userId },
      secret
    )
    await db.collection("permissions").insertMany([
      {
        permissionId: "synthetic-financial-create",
        module: "financial_records",
        action: "create",
        description: "Synthetic permission",
        isSystem: false,
      },
      {
        permissionId: "synthetic-availability-create",
        module: "financial_configuration",
        action: "availability_accounts",
        description: "Synthetic permission",
        isSystem: false,
      },
    ])
    await db.collection("role_permissions").insertMany([
      {
        churchId: churchA,
        roleId: "TREASURER",
        permissionId: "synthetic-financial-create",
      },
      {
        churchId: churchA,
        roleId: "TREASURER",
        permissionId: "synthetic-availability-create",
      },
    ])
    await db.collection("user_assignments").insertOne({
      churchId: churchA,
      userId,
      roles: ["TREASURER"],
      updatedAt: new Date(),
    })
    const adapter = new BunAdapter(),
      app = adapter.createApp()
    const ephemeral = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(),
    })
    const port = ephemeral.port
    await ephemeral.stop(true)
    const context = { adapter, runtime: adapter.runtime }
    app.set?.("hostname", "127.0.0.1")
    adapter.configure(app, port)
    new ControllersModule([
      FinancialRecordController,
      AvailabilityAccountController,
    ]).init(app, context)
    server = adapter.listen(app, port, () => {})
    origin = "http://127.0.0.1:" + port
  }, 15000)
  beforeEach(async () => {
    for (const name of [
      "financial_records",
      "availability_accounts",
      "availability_accounts_master",
      "cost_centers_master",
      "movement_bank",
      "financial_months",
      "financial_concepts",
      "churches",
    ])
      await db.collection(name).deleteMany({})
    bankA = Bank.create(
      TypeBankAccount.CURRENT_ACCOUNT,
      true,
      "Synthetic bank A",
      "A",
      "",
      "",
      Church.fromPrimitives({ churchId: churchA })
    )
    bankB = Bank.create(
      TypeBankAccount.CURRENT_ACCOUNT,
      true,
      "Synthetic bank B",
      "B",
      "",
      "",
      Church.fromPrimitives({ churchId: churchB })
    )
    for (const [churchId, availabilityAccountId, symbol] of [
      [churchA, accountA, "R$"],
      [churchB, accountB, "US$"],
    ] as const) {
      await db.collection("availability_accounts").insertOne({
        churchId,
        availabilityAccountId,
        accountName: "Synthetic cash",
        balance: 100,
        active: true,
        accountType: "CASH",
        lastUpdate: null,
        createdAt: new Date("2026-01-01T00:00:00Z"),
        symbol,
      })
      await db.collection("financial_months").insertOne({
        financialMonthId: "2026-12:" + churchId,
        churchId,
        month: 12,
        year: 2026,
        closed: false,
      })
      await db.collection("churches").insertOne({
        churchId,
        name: "Synthetic church",
        banks: [(churchId === churchA ? bankA : bankB).toPrimitives()],
      })
    }
    await db.collection("financial_concepts").insertOne(concept())
    uploads = 0
    spyOn(StorageProviderService, "getInstance").mockReturnValue({
      uploadFile: async () => {
        uploads++
        return "synthetic-voucher-key"
      },
      deleteFile: async () => {
        throw new Error("Unexpected storage deletion")
      },
    } as never)
    spyOn(QueueService, "getInstance").mockReturnValue({
      dispatch: async () => {},
    } as never)
  })
  afterEach(() => {
    spyOn(StorageProviderService, "getInstance").mockRestore()
    spyOn(QueueService, "getInstance").mockRestore()
  })
  afterAll(async () => {
    server?.close()
    if (db) await db.dropDatabase()
    await MongoClientFactory.closeClient()
    if (previousUri === undefined) delete process.env.MONGO_URI
    else process.env.MONGO_URI = previousUri
    if (previousSecret === undefined) delete process.env.JWT_SECRET
    else process.env.JWT_SECRET = previousSecret
  })
  async function post(
    body: Record<string, unknown>,
    bearer = token,
    path = route
  ) {
    const headers = new Headers({ authorization: "Bearer " + bearer })
    headers.set("content-type", "application/json")
    return fetch(origin + path, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    })
  }
  async function snapshot() {
    return {
      ownBalance: (
        await db
          .collection("availability_accounts")
          .findOne({ availabilityAccountId: accountA })
      )?.balance,
      foreignBalance: (
        await db
          .collection("availability_accounts")
          .findOne({ availabilityAccountId: accountB })
      )?.balance,
      records: await db.collection("financial_records").countDocuments({}),
      masters: await db
        .collection("availability_accounts_master")
        .countDocuments({}),
      movements: await db.collection("movement_bank").countDocuments({}),
      centers: await db.collection("cost_centers_master").countDocuments({}),
      uploads,
    }
  }

  const accountRoute = "/api/v1/finance/configuration/availability-account"
  const accountInput = {
    accountName: "Synthetic linked bank",
    accountType: "BANK",
    active: true,
    symbol: "R$",
    balance: 100,
  }
  const accountPost = (
    source: unknown,
    overrides: Record<string, unknown> = {},
    bearer = token
  ) => post({ ...accountInput, source, ...overrides }, bearer, accountRoute)
  const createdAccount = () =>
    db
      .collection("availability_accounts")
      .findOne({ accountName: accountInput.accountName })
  async function expectNoEffects() {
    expect(await createdAccount()).toBeNull()
    expect(
      await db.collection("availability_accounts").countDocuments({})
    ).toBe(2)
    expect(await snapshot()).toEqual({
      ownBalance: 100,
      foreignBalance: 100,
      records: 0,
      masters: 0,
      movements: 0,
      centers: 0,
      uploads: 0,
    })
  }
  it("rejects a foreign bank link before manual record can create a foreign movement", async () => {
    expect(
      (await accountPost(bankB.getBankId(), {}, noPermissionToken)).status
    ).toBe(403)
    const result = await accountPost(bankB.getBankId())
    const linked = await createdAccount()
    const manual = linked
      ? await post({
          ...valid,
          availabilityAccountId: linked.availabilityAccountId,
        })
      : undefined
    const movement = await db.collection("movement_bank").findOne({})
    const record = await db.collection("financial_records").findOne({})
    const current = linked ? await createdAccount() : undefined
    console.log("Synthetic foreign bank link observation", {
      status: result.status,
      owner: linked?.churchId,
      sourceOwner: linked?.source?.churchId,
      manualStatus: manual?.status,
      recordOwner: record?.churchId,
      movementOwner: movement?.churchId,
      movementAmount: movement?.amount,
      linkedBalance: current?.balance,
    })
    expect(result.status).toBe(400)
    await expectNoEffects()
  })
  it("creates a valid own bank link, rejects duplicate, and preserves legitimate manual movement", async () => {
    expect(
      (await accountPost(bankA.getBankId(), { churchId: churchB })).status
    ).toBe(201)
    const account = await createdAccount()
    expect(account).toMatchObject({
      churchId: churchA,
      balance: 100,
      source: { bankId: bankA.getBankId(), churchId: churchA },
    })
    expect((await accountPost(bankA.getBankId())).status).toBe(400)
    expect(
      await db.collection("availability_accounts").countDocuments({})
    ).toBe(3)
    expect(
      (
        await post({
          ...valid,
          availabilityAccountId: account!.availabilityAccountId,
        })
      ).status
    ).toBe(201)
    expect(await createdAccount()).toMatchObject({ balance: 125.25 })
    expect(await db.collection("movement_bank").findOne({})).toMatchObject({
      churchId: churchA,
      bankId: bankA.getBankId(),
      amount: 25.25,
    })
  })

  it("rejects malformed and ambiguous bank IDs without persisting an account", async () => {
    for (const source of [
      undefined,
      null,
      "",
      "missing",
      " " + bankA.getBankId(),
      [bankA.getBankId()],
      { bankId: bankA.getBankId() },
    ]) {
      expect((await accountPost(source)).status).toBe(400)
      await expectNoEffects()
    }
    const churches = db.collection("churches")
    const own = bankA.toPrimitives()
    const { churchId: _foreignOwner, ...foreignUrn } = bankB.toPrimitives()
    for (const banks of [
      [{ ...own, churchId: churchB }],
      [{ ...own, bankId: [own.bankId] }],
      [own, own],
      [own, { ...own, bankId: [own.bankId] }],
      [foreignUrn],
    ]) {
      await churches.updateOne({ churchId: churchA }, { $set: { banks } })
      const id =
        banks[0].bankId === bankB.getBankId()
          ? bankB.getBankId()
          : bankA.getBankId()
      expect((await accountPost(id)).status).toBe(400)
      await expectNoEffects()
    }
    await churches.updateOne(
      { churchId: churchA },
      { $set: { banks: [own], churchId: [churchA, churchB] } }
    )
    expect((await accountPost(bankA.getBankId())).status).toBe(400)
    await expectNoEffects()
    await churches.updateOne(
      { churchId: [churchA, churchB] },
      { $set: { churchId: churchA } }
    )
    await churches.insertOne({ churchId: churchA, banks: [own] })
    expect((await accountPost(bankA.getBankId())).status).toBe(400)
    await expectNoEffects()
  })
  it("accepts an own legacy bank without embedded church ID from the exact root", async () => {
    const { churchId: _owner, ...bank } = bankA.toPrimitives()
    await db
      .collection("churches")
      .updateOne(
        { churchId: churchA },
        { $set: { banks: [{ ...bank, bankId: "legacy-own-bank" }] } }
      )
    expect((await accountPost("legacy-own-bank")).status).toBe(201)
    expect(await createdAccount()).toMatchObject({
      churchId: churchA,
      source: { bankId: "legacy-own-bank", churchId: churchA },
    })
  })
  it("validates the persisted provider bank on the real subscriber path", async () => {
    bankA.setProvider(Provider.ASAAS)
    await db
      .collection("churches")
      .updateOne(
        { churchId: churchA },
        { $set: { banks: [bankA.toPrimitives()] } }
      )
    const subscriber = new CreateAvailabilityAccountSubscriber()
    const event = (source: string) =>
      new CreateAvailabilityAccountDomainEvent({
        churchId: churchA,
        accountName: accountInput.accountName,
        accountType: AccountType.BANK,
        balance: 0.41,
        symbol: "R$",
        source,
      })
    await expect(subscriber.handle(event(bankB.getBankId()))).rejects.toThrow(
      "Bank not found"
    )
    await expectNoEffects()
    await subscriber.handle(event(bankA.getBankId()))
    expect(await createdAccount()).toMatchObject({
      churchId: churchA,
      balance: 0.41,
      source: {
        bankId: bankA.getBankId(),
        churchId: churchA,
        provider: Provider.ASAAS,
      },
    })
    await expect(subscriber.handle(event(bankA.getBankId()))).rejects.toThrow()
    expect(
      await db.collection("availability_accounts").countDocuments({})
    ).toBe(3)
  })
  it("preserves CASH, WALLET and INVESTMENT creation contracts", async () => {
    for (const [type, source] of [
      ["CASH", undefined],
      ["WALLET", "synthetic-wallet"],
      ["INVESTMENT", undefined],
    ]) {
      expect(
        (await accountPost(source, { accountType: type, accountName: type }))
          .status
      ).toBe(201)
      const account = await db
        .collection("availability_accounts")
        .findOne({ accountName: type })
      expect(account).toMatchObject({
        churchId: churchA,
        accountType: type,
        balance: 100,
      })
      if (source) expect(account?.source).toBe(source)
    }
  })
})
