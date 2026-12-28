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
import { randomUUID } from "node:crypto"
import jwt from "jsonwebtoken"
import { MongoClientFactory } from "@abejarano/ts-mongodb-criteria"
import type { Db } from "mongodb"
import {
  BunAdapter,
  ControllersModule,
  FileUploadModule,
} from "bun-platform-kit"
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
  testUri && process.env.MANUAL_RECORD_HTTP_TEST === "1"
    ? describe
    : describe.skip
const churchA = "synthetic-manual-a",
  churchB = "synthetic-manual-b"
const accountA = "synthetic-account-a",
  accountB = "synthetic-account-b"
const conceptA = "synthetic-income-a",
  conceptB = "synthetic-income-b"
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

function concept(
  churchId: string,
  financialConceptId: string,
  active = true,
  type = "INCOME"
) {
  return {
    churchId,
    financialConceptId,
    name: "Synthetic concept",
    description: "",
    active,
    type,
    statementCategory: type === "INCOME" ? "REVENUE" : "OTHER",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    affectsCashFlow: true,
    affectsResult: true,
    affectsBalance: false,
    isOperational: true,
  }
}

suite("Manual financial record HTTP on isolated Mongo replica set", () => {
  let db: Db,
    server: { close(): void },
    origin: string,
    token: string,
    noPermissionToken: string
  let uploads = 0,
    deletes = 0
  const previousUri = process.env.MONGO_URI,
    previousSecret = process.env.JWT_SECRET
  const secret = randomUUID() + randomUUID()
  beforeAll(async () => {
    const uri = new URL(testUri!)
    if (uri.hostname !== "127.0.0.1")
      throw new Error("Synthetic loopback Mongo required")
    uri.pathname = "/gloria_manual_record_" + randomUUID().replaceAll("-", "")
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
    await db.collection("permissions").insertOne({
      permissionId: "synthetic-financial-create",
      module: "financial_records",
      action: "create",
      description: "Synthetic permission",
      isSystem: false,
    })
    await db.collection("role_permissions").insertOne({
      churchId: churchA,
      roleId: "TREASURER",
      permissionId: "synthetic-financial-create",
    })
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
    new FileUploadModule({
      maxBodyBytes: 1024 * 1024,
      maxFileBytes: 1024 * 1024,
      maxFiles: 10,
      allowedMimeTypes: ["application/pdf"],
    }).init(app, context)
    adapter.configure(app, port)
    new ControllersModule([FinancialRecordController]).init(app, context)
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
        costCenters: [
          {
            costCenterId: "center-" + churchId,
            churchId,
            name: "Synthetic center",
            description: "",
            active: true,
            category: "ESPECIAL_PROJECT",
            createdAt: new Date(),
            responsible: {
              memberId: "synthetic-member",
              name: "Synthetic",
              email: "synthetic@example.invalid",
              phone: "",
            },
          },
        ],
      })
    }
    await db
      .collection("financial_concepts")
      .insertMany([
        concept(churchA, conceptA),
        concept(churchB, conceptB),
        concept(churchA, "synthetic-outgo", true, "OUTGO"),
      ])
    uploads = 0
    deletes = 0
    spyOn(StorageProviderService, "getInstance").mockReturnValue({
      uploadFile: async () => {
        uploads++
        return "synthetic-voucher-key"
      },
      deleteFile: async () => {
        deletes++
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
    body: Record<string, unknown> | FormData,
    bearer = token
  ) {
    const headers = new Headers({ authorization: "Bearer " + bearer })
    if (!(body instanceof FormData))
      headers.set("content-type", "application/json")
    return fetch(origin + route, {
      method: "POST",
      headers,
      body: body instanceof FormData ? body : JSON.stringify(body),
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
  const unchanged = {
    ownBalance: 100,
    foreignBalance: 100,
    records: 0,
    masters: 0,
    movements: 0,
    centers: 0,
    uploads: 0,
  }
  function form(body: Record<string, unknown> = valid, fileKey = "file") {
    const value = new FormData()
    for (const [key, field] of Object.entries(body))
      value.append(key, String(field))
    value.append(
      fileKey,
      new File(["synthetic PDF"], "synthetic.pdf", { type: "application/pdf" })
    )
    return value
  }

  it("denies create-permitted actor selecting foreign account without any effects", async () => {
    expect((await post(valid, noPermissionToken)).status).toBe(403)
    const response = await post({ ...valid, availabilityAccountId: accountB })
    const state = await snapshot()
    console.log("Synthetic foreign manual observation", {
      status: response.status,
      ...state,
    })
    expect({ status: response.status, ...state }).toEqual({
      status: 400,
      ...unchanged,
    })
  })

  it("rejects mass assignment of actor, identity and reference before any effects", async () => {
    const response = await post({
      ...valid,
      createdBy: "forged actor",
      financialRecordId: "urn:financialRecord:forged",
      reference: { type: "forged", entityId: "synthetic-id" },
    })
    const state = await snapshot()
    const persisted = await db.collection("financial_records").findOne({})
    console.log("Synthetic mass assignment observation", {
      status: response.status,
      ...state,
      forgedActor: persisted?.createdBy === "forged actor",
      forgedId: persisted?.financialRecordId === "urn:financialRecord:forged",
      forgedReference: persisted?.reference?.type === "forged",
    })
    expect(response.status).toBe(422)
    expect(state).toEqual(unchanged)
    expect(persisted).toBeNull()
  })

  it("rejects every forbidden field in strict JSON before any ledger or upload effect", async () => {
    const fields = {
      churchId: churchB,
      createdBy: "forged actor",
      source: "AUTO",
      status: "RECONCILED",
      bankingOperation: { churchId: churchB },
      voucher: "synthetic-direct-storage-key",
      financialRecordId: "urn:financialRecord:forged",
      reference: { type: "forged", entityId: "synthetic-id" },
      recurringPaymentId: "synthetic-recurrence",
      recurringCompetence: "2026-12",
      bankingExternalReference: "synthetic-external",
      type: "REVERSAL",
      userId: "synthetic-other-user",
    }
    for (const [field, value] of Object.entries(fields)) {
      expect((await post({ ...valid, [field]: value })).status).toBe(422)
      expect(await snapshot()).toEqual(unchanged)
    }
    expect(
      (await post(form({ ...valid, createdBy: "forged actor" }))).status
    ).toBe(422)
    expect(await snapshot()).toEqual(unchanged)
  })

  it("validates actual transport, strict dates and decimal literals without silently coercing", async () => {
    for (const body of [
      { ...valid, amount: "25.25" },
      { ...valid, amount: 0 },
      { ...valid, amount: -25 },
      { ...valid, amount: null },
      { ...valid, amount: [25] },
      { ...valid, date: "2026-02-30" },
      { ...valid, date: "2026-12-15T00:00:00.000Z" },
      { ...valid, date: "0000-01-01" },
      { ...valid, financialConceptId: [conceptA] },
      { ...valid, availabilityAccountId: " " + accountA },
      { ...valid, description: { text: "synthetic" } },
    ])
      expect((await post(body)).status).toBe(422)
    for (const amount of [
      "+25",
      "-25",
      "25e0",
      " 25",
      "25 ",
      "025",
      "25,25",
      "0",
      "0.0",
      "1e400",
      "9007199254740993",
      "0.10000000000000001",
    ]) {
      expect((await post(form({ ...valid, amount }))).status).toBe(422)
    }
    const duplicateField = form()
    duplicateField.append("amount", "26")
    expect((await post(duplicateField)).status).toBe(422)
    const duplicateFile = form()
    duplicateFile.append(
      "file",
      new File(["synthetic"], "other.pdf", { type: "application/pdf" })
    )
    expect((await post(duplicateFile)).status).toBe(422)
    expect((await post(form(valid, "voucher"))).status).toBe(422)
    const unsupported = await fetch(origin + route, {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        amount: "25.25",
        date: valid.date,
        financialConceptId: conceptA,
        availabilityAccountId: accountA,
      }),
    })
    expect(unsupported.status).toBe(415)
    expect(await snapshot()).toEqual(unchanged)
  })

  it("rejects inactive, corrupt or foreign catalog accounts and concepts before upload", async () => {
    for (const body of [
      { ...valid, financialConceptId: conceptB },
      { ...valid, availabilityAccountId: accountB },
    ])
      expect((await post(form(body))).status).toBe(400)
    for (const active of [false, [true], "true"]) {
      await db
        .collection("availability_accounts")
        .updateOne({ availabilityAccountId: accountA }, { $set: { active } })
      expect((await post(form())).status).toBe(400)
    }
    await db
      .collection("availability_accounts")
      .updateOne(
        { availabilityAccountId: accountA },
        { $set: { active: true, churchId: [churchA, churchB] } }
      )
    expect((await post(form())).status).toBe(400)
    await db
      .collection("availability_accounts")
      .updateOne(
        { availabilityAccountId: accountA },
        { $set: { churchId: churchA, accountType: "INVESTMENT" } }
      )
    expect((await post(form())).status).toBe(400)
    await db
      .collection("availability_accounts")
      .updateOne(
        { availabilityAccountId: accountA },
        { $set: { accountType: "CASH" } }
      )
    for (const active of [false, [true], "true"]) {
      await db
        .collection("financial_concepts")
        .updateOne({ financialConceptId: conceptA }, { $set: { active } })
      expect((await post(form())).status).toBe(400)
    }
    await db
      .collection("financial_concepts")
      .updateOne(
        { financialConceptId: conceptA },
        { $set: { active: true, churchId: [churchA, churchB] } }
      )
    expect((await post(form())).status).toBe(400)
    expect(await snapshot()).toEqual(unchanged)
  })

  it("requires the OUTGO cost center to be active and exactly owned by the church", async () => {
    const outgo = { ...valid, financialConceptId: "synthetic-outgo" }
    expect((await post(form(outgo))).status).toBe(400)
    expect(
      (await post(form({ ...outgo, costCenterId: "center-" + churchB }))).status
    ).toBe(400)
    const center = "center-" + churchA
    await db
      .collection("churches")
      .updateOne(
        { churchId: churchA },
        { $set: { "costCenters.0.active": false } }
      )
    expect((await post(form({ ...outgo, costCenterId: center }))).status).toBe(
      400
    )
    await db.collection("churches").updateOne(
      { churchId: churchA },
      {
        $set: {
          "costCenters.0.active": true,
          "costCenters.0.churchId": churchB,
        },
      }
    )
    expect((await post(form({ ...outgo, costCenterId: center }))).status).toBe(
      400
    )
    await db.collection("churches").updateOne(
      { churchId: churchA },
      {
        $set: {
          "costCenters.0.churchId": churchA,
          churchId: [churchA, churchB],
        },
      }
    )
    expect((await post(form({ ...outgo, costCenterId: center }))).status).toBe(
      400
    )
    expect(await snapshot()).toEqual(unchanged)
  })

  it("rejects a closed accounting month before storage and keeps core validation for JSON", async () => {
    await db
      .collection("financial_months")
      .updateOne({ churchId: churchA }, { $set: { closed: true } })
    expect((await post(form())).status).toBe(400)
    expect(await snapshot()).toEqual(unchanged)
    expect((await post(valid)).status).toBe(400)
    expect(await snapshot()).toEqual(unchanged)
  })

  it("registers legitimate own CASH JSON and derives actor and tenant from JWT", async () => {
    const response = await post(valid)
    expect(response.status).toBe(201)
    expect(await snapshot()).toEqual({
      ...unchanged,
      ownBalance: 125.25,
      records: 1,
      masters: 1,
    })
    const record = await db.collection("financial_records").findOne({})
    expect(record).toMatchObject({
      churchId: churchA,
      createdBy: actor,
      amount: 25.25,
      date: new Date("2026-12-15T00:00:00.000Z"),
      description: valid.description,
      source: "MANUAL",
      status: "CLEARED",
      availabilityAccount: { availabilityAccountId: accountA, symbol: "R$" },
    })
    expect(record?.financialRecordId).toBeTruthy()
    const master = await db
      .collection("availability_accounts_master")
      .findOne({})
    expect(master).toMatchObject({
      churchId: churchA,
      totalInput: 25.25,
      totalOutput: 0,
      month: 12,
      year: 2026,
    })
  })

  it("registers legitimate own CASH multipart file with literal decimal and no description", async () => {
    const { description, ...fields } = valid
    const response = await post(form({ ...fields, amount: "25.125" }))
    expect(response.status).toBe(201)
    expect(await snapshot()).toEqual({
      ...unchanged,
      ownBalance: 125.125,
      records: 1,
      masters: 1,
      uploads: 1,
    })
    const record = await db.collection("financial_records").findOne({})
    expect(record).toMatchObject({
      churchId: churchA,
      createdBy: actor,
      amount: 25.125,
      voucher: "synthetic-voucher-key",
      source: "MANUAL",
      status: "CLEARED",
    })
    expect(record?.description ?? undefined).toBeUndefined()
    expect(deletes).toBe(0)
  })

  it("preserves legitimate own OUTGO and cost center effects", async () => {
    const response = await post({
      ...valid,
      financialConceptId: "synthetic-outgo",
      costCenterId: "center-" + churchA,
    })
    expect(response.status).toBe(201)
    expect(await snapshot()).toEqual({
      ...unchanged,
      ownBalance: 74.75,
      records: 1,
      masters: 1,
      centers: 1,
    })
    const record = await db.collection("financial_records").findOne({})
    expect(record).toMatchObject({
      churchId: churchA,
      createdBy: actor,
      type: "OUTGO",
      costCenter: { costCenterId: "center-" + churchA },
    })
  })
})
