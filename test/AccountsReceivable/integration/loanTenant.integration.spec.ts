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
import {
  MongoClientFactory,
  MongoTransaction,
} from "@abejarano/ts-mongodb-criteria"
import type { Db } from "mongodb"
import {
  BunAdapter,
  ControllersModule,
  FileUploadModule,
} from "bun-platform-kit"
import { AccountReceivableController } from "@/AccountsReceivable/infrastructure/http/controllers/AccountReceivable.controller"
import { QueueService } from "@/package/queue/infrastructure/QueueService"
import { QueueName } from "@/package/queue/domain"
import { AccountsReceivableMongoRepository } from "@/AccountsReceivable/infrastructure/persistence/AccountsReceivableMongoRepository"
import { FinanceRecordMongoRepository } from "@/Financial/infrastructure/persistence/FinanceRecordMongoRepository"
import { AvailabilityAccountMasterMongoRepository } from "@/Financial/infrastructure/persistence/AvailabilityAccountMasterMongoRepository"
import { CostCenterMasterMongoRepository } from "@/Financial/infrastructure/persistence/CostCenterMasterMongoRepository"
import { FinancialYearMongoRepository } from "@/ConsolidatedFinancial/infrastructure"
import { AvailabilityAccountMongoRepository } from "@/FinanceConfig/infrastructure/presistence/AvailabilityAccountMongoRepository"
import { FinancialConceptMongoRepository } from "@/FinanceConfig/infrastructure/presistence/FinancialConceptMongoRepository"
import { MovementBankMongoRepository } from "@/Banking/infrastructure/persistence/MovementBankMongoRepository"
import { GenericException } from "@/Shared/domain"

const uri = process.env.MONGO_TEST_URI
const suite =
  uri && process.env.LOAN_HTTP_TEST === "1" ? describe : describe.skip
const churchA = "synthetic-loan-church-a",
  churchB = "synthetic-loan-church-b"
const accountA = "synthetic-loan-account-a",
  accountB = "synthetic-loan-account-b"
const conceptA = "synthetic-loan-concept-a",
  conceptB = "synthetic-loan-concept-b"
const bankA = "synthetic-loan-bank-a",
  bankB = "synthetic-loan-bank-b"
const actorName = "Synthetic Treasurer",
  userId = "synthetic-user-" + randomUUID()
const memberId = "synthetic-member-a",
  memberDni = "synthetic-dni-a"
const route = "/api/v1/account-receivable"
const valid = {
  debtor: {
    debtorType: "MEMBER",
    debtorDNI: memberDni,
    name: "Synthetic debtor",
    phone: "55555555",
    email: "debtor@example.invalid",
    address: "Synthetic address",
  },
  type: "LOAN",
  description: "Synthetic loan",
  financialConceptId: conceptA,
  availabilityAccountId: accountA,
  installments: [
    { amount: 10, dueDate: "2027-01-15" },
    { amount: 15.25, dueDate: "2027-02-15" },
  ],
}

suite("Loan tenant HTTP on isolated Mongo replica set", () => {
  let db: Db,
    server: { close(): void },
    origin: string,
    token: string,
    noPermission: string
  let notifications: Array<{
    churchId: string
    memberId: string[]
    data: { id: string }
  }> = []
  let dispatchObservations: Promise<{ ar: number; records: number }>[] = []
  let failNotification = false
  const previousUri = process.env.MONGO_URI,
    previousSecret = process.env.JWT_SECRET

  beforeAll(async () => {
    const parsed = new URL(uri!)
    if (parsed.hostname !== "127.0.0.1")
      throw new Error("Synthetic loopback Mongo required")
    parsed.pathname = "/gloria_loan_" + randomUUID().replaceAll("-", "")
    parsed.searchParams.set("readPreference", "primary")
    parsed.searchParams.set("readConcernLevel", "majority")
    parsed.searchParams.set("w", "majority")
    process.env.MONGO_URI = parsed.href
    const secret = randomUUID() + randomUUID()
    process.env.JWT_SECRET = secret
    const client = await MongoClientFactory.createClient()
    db = client.db()
    expect((await db.admin().command({ hello: 1 })).setName).toBeDefined()
    // Initialize actual repository indexes before the fixture's first transaction.
    await AccountsReceivableMongoRepository.getInstance().one({
      accountReceivableId: "fixture-index",
    })
    await FinanceRecordMongoRepository.getInstance().one({
      financialRecordId: "fixture-index",
    })
    await AvailabilityAccountMasterMongoRepository.getInstance().one({
      availabilityAccountMasterId: "fixture-index",
    })
    await CostCenterMasterMongoRepository.getInstance().one({
      costCenterMasterId: "fixture-index",
    })
    await FinancialYearMongoRepository.getInstance().one({
      financialMonthId: "fixture-index",
    })
    await AvailabilityAccountMongoRepository.getInstance().one({
      availabilityAccountId: "fixture-index",
    })
    await FinancialConceptMongoRepository.getInstance().one({
      financialConceptId: "fixture-index",
    })
    await MovementBankMongoRepository.getInstance().one({
      movementBankId: "fixture-index",
    })
    const payload = {
      userId,
      churchId: churchA,
      name: actorName,
      email: "synthetic@example.invalid",
      isSuperUser: false,
      isSuperuser: false,
      lang: "es",
      symbolFormatMoney: "R$",
    }
    token = jwt.sign(payload, secret)
    noPermission = jwt.sign(
      { ...payload, userId: "unassigned-" + userId },
      secret
    )
    await db
      .collection("permissions")
      .insertOne({
        permissionId: "synthetic-ar-manage",
        module: "accounts_receivable",
        action: "manage",
        description: "Synthetic manage",
        isSystem: false,
      })
    await db
      .collection("role_permissions")
      .insertOne({
        churchId: churchA,
        roleId: "TREASURER",
        permissionId: "synthetic-ar-manage",
      })
    await db
      .collection("user_assignments")
      .insertOne({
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
    new ControllersModule([AccountReceivableController]).init(app, context)
    server = adapter.listen(app, port, () => {})
    origin = "http://127.0.0.1:" + port
  }, 15000)

  beforeEach(async () => {
    for (const name of [
      "accounts_receivable",
      "financial_records",
      "availability_accounts",
      "availability_accounts_master",
      "cost_centers_master",
      "movement_bank",
      "financial_months",
      "financial_concepts",
      "churches",
      "members",
    ])
      await db.collection(name).deleteMany({})
    const now = new Date()
    for (const [
      churchId,
      availabilityAccountId,
      financialConceptId,
      bankId,
      symbol,
    ] of [
      [churchA, accountA, conceptA, bankA, "R$"],
      [churchB, accountB, conceptB, bankB, "R$"],
    ] as const) {
      await db
        .collection("churches")
        .insertOne({
          churchId,
          name: "Synthetic church",
          status: "ACTIVE",
          banks: [
            {
              bankId,
              churchId,
              name: "Synthetic bank",
              active: true,
              accountType: "CHECKING",
            },
          ],
        })
      await db
        .collection("availability_accounts")
        .insertOne({
          churchId,
          availabilityAccountId,
          accountName: "Synthetic account",
          balance: 100,
          active: true,
          accountType: "BANK",
          source: { bankId },
          symbol,
          createdAt: now,
          lastUpdate: null,
        })
      await db
        .collection("financial_concepts")
        .insertOne({
          churchId,
          financialConceptId,
          name: "Synthetic loan concept",
          description: "",
          active: true,
          type: "OUTGO",
          statementCategory: "OTHER",
          createdAt: now,
          affectsCashFlow: true,
          affectsResult: true,
          affectsBalance: false,
          isOperational: true,
        })
      await db
        .collection("financial_months")
        .insertOne({
          financialMonthId: "synthetic:" + churchId,
          churchId,
          month: now.getUTCMonth() + 1,
          year: now.getUTCFullYear(),
          closed: false,
        })
    }
    await db
      .collection("members")
      .insertOne({
        memberId,
        dni: memberDni,
        name: "Synthetic Member",
        status: "APPROVED",
        church: { churchId: churchA, name: "Synthetic church" },
        settings: { lang: "es" },
        email: "member@example.invalid",
        phone: "55555555",
      })
    notifications = []
    dispatchObservations = []
    failNotification = false
    spyOn(QueueService, "getInstance").mockReturnValue({
      dispatch: (name: QueueName, data: any) => {
        if (name === QueueName.NotifyFCMJob) {
          notifications.push({
            churchId: data.churchId,
            memberId: data.memberId,
            data: { id: data.data.id },
          })
          dispatchObservations.push(
            Promise.all([
              db.collection("accounts_receivable").countDocuments({}),
              db.collection("financial_records").countDocuments({}),
            ]).then(([ar, records]) => ({ ar, records }))
          )
          if (failNotification)
            throw new Error("Synthetic notification adapter failure")
        }
      },
    } as never)
  })
  afterEach(async () => {
    await Promise.all(dispatchObservations)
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
    body: Record<string, unknown> | FormData = valid,
    bearer = token
  ) {
    const headers: Record<string, string> = {
      Authorization: "Bearer " + bearer,
    }
    if (!(body instanceof FormData))
      headers["Content-Type"] = "application/json"
    return fetch(origin + route, {
      method: "POST",
      headers,
      body: body instanceof FormData ? body : JSON.stringify(body),
    })
  }
  async function snapshot() {
    return {
      ar: await db.collection("accounts_receivable").countDocuments({}),
      records: await db.collection("financial_records").countDocuments({}),
      balanceA: (
        await db
          .collection("availability_accounts")
          .findOne({ availabilityAccountId: accountA })
      )?.balance,
      balanceB: (
        await db
          .collection("availability_accounts")
          .findOne({ availabilityAccountId: accountB })
      )?.balance,
      masters: await db
        .collection("availability_accounts_master")
        .countDocuments({}),
      centers: await db.collection("cost_centers_master").countDocuments({}),
      movements: await db.collection("movement_bank").countDocuments({}),
      notifications: notifications.length,
    }
  }
  const unchanged = {
    ar: 0,
    records: 0,
    balanceA: 100,
    balanceB: 100,
    masters: 0,
    centers: 0,
    movements: 0,
    notifications: 0,
  }
  const committed = {
    ...unchanged,
    ar: 1,
    records: 1,
    balanceA: 74.75,
    masters: 1,
    movements: 1,
    notifications: 1,
  }

  it("rejects a LOAN with both foreign IDs before AR, notification or ledger effects", async () => {
    expect((await post(valid, noPermission)).status).toBe(403)
    const response = await post({
      ...valid,
      financialConceptId: conceptB,
      availabilityAccountId: accountB,
    })
    const state = await snapshot()
    const ar = await db.collection("accounts_receivable").findOne({})
    const record = await db.collection("financial_records").findOne({})
    const movement = await db.collection("movement_bank").findOne({})
    console.log("Synthetic LOAN foreign observation", {
      status: response.status,
      ...state,
      arChurch: ar?.churchId,
      arConceptChurch: ar?.financialConcept?.churchId,
      recordChurch: record?.churchId,
      movementChurch: movement?.churchId,
      notificationTenant: notifications[0]?.churchId,
      notificationObserved: await Promise.all(dispatchObservations),
    })
    expect({ status: response.status, ...state }).toEqual({
      status: 400,
      ...unchanged,
    })
  })
  it("rejects own concept and foreign account before any effects", async () => {
    const response = await post({ ...valid, availabilityAccountId: accountB })
    const state = await snapshot()
    console.log("Synthetic LOAN mixed foreign account", {
      status: response.status,
      ...state,
    })
    expect({ status: response.status, ...state }).toEqual({
      status: 400,
      ...unchanged,
    })
  })
  it("rejects foreign concept and own account before any effects", async () => {
    const response = await post({ ...valid, financialConceptId: conceptB })
    const state = await snapshot()
    console.log("Synthetic LOAN mixed foreign concept", {
      status: response.status,
      ...state,
    })
    expect({ status: response.status, ...state }).toEqual({
      status: 400,
      ...unchanged,
    })
  })
  it("registers legitimate own loan atomically and notifies only after ledger commit", async () => {
    const response = await post({
      ...valid,
      churchId: churchB,
      createdBy: "forged",
      symbol: "USD",
    })
    expect(response.status).toBe(201)
    expect(await snapshot()).toEqual(committed)
    const ar = await db.collection("accounts_receivable").findOne({})
    const record = await db.collection("financial_records").findOne({})
    expect(ar).toMatchObject({
      churchId: churchA,
      createdBy: actorName,
      amountTotal: 25.25,
      status: "PENDING",
      symbol: "R$",
      financialConcept: { churchId: churchA, financialConceptId: conceptA },
    })
    expect(record).toMatchObject({
      churchId: churchA,
      createdBy: userId,
      amount: 25.25,
      status: "CLEARED",
      source: "MANUAL",
      availabilityAccount: { availabilityAccountId: accountA },
    })
    expect(await db.collection("movement_bank").findOne({})).toMatchObject({
      bankId: bankA,
      churchId: churchA,
      amount: 25.25,
      operationType: "WITHDRAWAL",
    })
    expect(notifications).toEqual([
      {
        churchId: churchA,
        memberId: [memberId],
        data: { id: ar?.accountReceivableId },
      },
    ])
    expect(await Promise.all(dispatchObservations)).toEqual([
      { ar: 1, records: 1 },
    ])
  })
  it("rejects missing, malformed, padded and ambiguous catalog IDs without side effects", async () => {
    for (const fields of [
      { financialConceptId: "missing" },
      { availabilityAccountId: "missing" },
      { financialConceptId: " " + conceptA },
      { availabilityAccountId: accountA + " " },
      { financialConceptId: [conceptA] },
      { availabilityAccountId: [accountA] },
      { financialConceptId: undefined },
      { availabilityAccountId: undefined },
    ]) {
      const response = await post({ ...valid, ...fields })
      expect([400, 422]).toContain(response.status)
      expect(await snapshot()).toEqual(unchanged)
    }
    await db
      .collection("financial_concepts")
      .updateOne(
        { financialConceptId: conceptA },
        { $set: { churchId: [churchA, churchB] } }
      )
    expect((await post()).status).toBe(400)
    expect(await snapshot()).toEqual(unchanged)
    await db
      .collection("financial_concepts")
      .updateOne(
        { financialConceptId: conceptA },
        { $set: { churchId: churchA } }
      )
    await db
      .collection("availability_accounts")
      .updateOne(
        { availabilityAccountId: accountA },
        { $set: { churchId: [churchA, churchB] } }
      )
    expect((await post()).status).toBe(400)
    expect(await snapshot()).toEqual(unchanged)
    await db
      .collection("availability_accounts")
      .updateOne(
        { availabilityAccountId: accountA },
        { $set: { churchId: churchA, availabilityAccountId: [accountA] } }
      )
    expect((await post()).status).toBe(400)
    expect(await snapshot()).toEqual(unchanged)
    await db
      .collection("availability_accounts")
      .updateOne(
        { availabilityAccountId: accountA },
        { $set: { availabilityAccountId: accountA } }
      )
    await db
      .collection("financial_concepts")
      .updateOne(
        { financialConceptId: conceptA },
        { $set: { financialConceptId: [conceptA] } }
      )
    expect((await post()).status).toBe(400)
    expect(await snapshot()).toEqual(unchanged)
  })
  it("rejects foreign concepts for every non-LOAN type and preserves legitimate non-LOAN behavior", async () => {
    for (const type of [
      "CONTRIBUTION",
      "SERVICE",
      "INTERINSTITUTIONAL",
      "RENTAL",
      "FINANCIAL",
      "LEGAL",
    ]) {
      expect(
        (await post({ ...valid, type, financialConceptId: conceptB })).status
      ).toBe(400)
      expect(await snapshot()).toEqual(unchanged)
    }
    expect(
      (
        await post({
          ...valid,
          type: "CONTRIBUTION",
          availabilityAccountId: undefined,
        })
      ).status
    ).toBe(201)
    expect(await snapshot()).toEqual({ ...unchanged, ar: 1, notifications: 1 })
    expect(await Promise.all(dispatchObservations)).toEqual([
      { ar: 1, records: 0 },
    ])
    expect(
      (
        await post({
          ...valid,
          type: "SERVICE",
          availabilityAccountId: undefined,
        })
      ).status
    ).toBe(201)
    expect(await snapshot()).toEqual({ ...unchanged, ar: 2, notifications: 1 })
  })
  it("preserves actual web multipart contract, without attaching the ignored file to ledger", async () => {
    const form = new FormData()
    for (const [key, value] of Object.entries({
      ...valid,
      churchId: churchB,
      createdBy: "client",
      symbol: "USD",
    }))
      form.append(
        key,
        typeof value === "object" ? JSON.stringify(value) : String(value)
      )
    form.append(
      "file",
      new File(["synthetic PDF"], "voucher.pdf", { type: "application/pdf" })
    )
    expect((await post(form)).status).toBe(201)
    expect(await snapshot()).toEqual(committed)
    const record = await db.collection("financial_records").findOne({})
    expect(record?.voucher ?? undefined).toBeUndefined()
    expect(record?.createdBy).toBe(userId)
    expect(await Promise.all(dispatchObservations)).toEqual([
      { ar: 1, records: 1 },
    ])
  })
  it("rolls back receivable, ledger, balance, master and bank movement after a late fault; never notifies", async () => {
    const repository = MovementBankMongoRepository.getInstance()
    const original = repository.upsert.bind(repository)
    const observed: Array<{
      ar: number
      records: number
      masters: number
      movements: number
      balance: number
    }> = []
    const fault = spyOn(repository, "upsert").mockImplementation(
      async (record, transaction) => {
        await original(record, transaction)
        const session = MongoTransaction.sessionFor(transaction)
        expect(session).toBeDefined()
        observed.push({
          ar: await db
            .collection("accounts_receivable")
            .countDocuments({}, { session }),
          records: await db
            .collection("financial_records")
            .countDocuments({}, { session }),
          masters: await db
            .collection("availability_accounts_master")
            .countDocuments({}, { session }),
          movements: await db
            .collection("movement_bank")
            .countDocuments({}, { session }),
          balance: (
            await db
              .collection("availability_accounts")
              .findOne({ availabilityAccountId: accountA }, { session })
          )?.balance,
        })
        throw new GenericException("Synthetic late write fault")
      }
    )
    try {
      expect((await post()).status).toBe(400)
      expect(observed).toEqual([
        { ar: 1, records: 1, masters: 1, movements: 1, balance: 74.75 },
      ])
      expect(await snapshot()).toEqual(unchanged)
      expect(dispatchObservations).toHaveLength(0)
    } finally {
      fault.mockRestore()
    }
  })
  it("notification adapter failure after commit does not rollback or reexecute loan", async () => {
    failNotification = true
    expect((await post()).status).toBe(201)
    expect(await snapshot()).toEqual(committed)
    expect(await Promise.all(dispatchObservations)).toEqual([
      { ar: 1, records: 1 },
    ])
  })
})
