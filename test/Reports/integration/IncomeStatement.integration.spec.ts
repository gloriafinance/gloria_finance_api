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
import type { CommandStartedEvent, Db, MongoClient } from "mongodb"
import { IncomeStatement } from "@/Reports/applications/IncomeStatement"
import { FinanceRecordMongoRepository } from "@/Financial/infrastructure/persistence/FinanceRecordMongoRepository"
import { AvailabilityAccountMasterMongoRepository } from "@/Financial/infrastructure/persistence/AvailabilityAccountMasterMongoRepository"
import { CostCenterMasterMongoRepository } from "@/Financial/infrastructure/persistence/CostCenterMasterMongoRepository"
import { ChurchMongoRepository } from "@/Church/infrastructure/persistence/ChurchMongoRepository"
import { GenericException } from "@/Shared/domain"

const testMongoUri = process.env.MONGO_TEST_URI
const suite = testMongoUri ? describe : describe.skip
const churchId = "church-summary"
const other = "church-summary-other"
const period = { churchId, year: 2026, month: 12 }
const accounts = AvailabilityAccountMasterMongoRepository.getInstance()
const centers = CostCenterMasterMongoRepository.getInstance()
const useCase = new IncomeStatement(
  FinanceRecordMongoRepository.getInstance(),
  centers,
  accounts,
  ChurchMongoRepository.getInstance()
)
const updatedAt = new Date("2026-12-31T23:59:59.999Z")

type RecordFixture = [
  id: string,
  symbol: string,
  amount: number,
  type: "INCOME" | "OUTGO",
  date: string,
  church?: string,
  status?: string,
  affectsResult?: boolean,
]
function record([
  id,
  symbol,
  amount,
  type,
  date,
  church = churchId,
  status = "CLEARED",
  affectsResult = true,
]: RecordFixture) {
  return {
    financialRecordId: id,
    churchId: church,
    date: new Date(date),
    type,
    amount,
    status,
    financialConcept: {
      statementCategory: type === "INCOME" ? "REVENUE" : "OPEX",
      affectsResult,
      affectsCashFlow: true,
    },
    availabilityAccount: { symbol },
  }
}
async function incrementAccount(
  church: string,
  account: string,
  symbol: string,
  amount: number,
  operationType: "MONEY_IN" | "MONEY_OUT",
  year = 2026,
  month = 12
) {
  await accounts.incrementMovement({
    churchId: church,
    availabilityAccountId: account,
    accountName: account,
    symbol,
    amount,
    operationType,
    period: { year, month },
    updatedAt,
  })
}
async function incrementCenter(
  church: string,
  symbol: string,
  amount: number,
  year = 2026,
  month = 12
) {
  await centers.incrementTotal({
    churchId: church,
    symbol,
    amount,
    costCenterId: "shared-cost-center",
    costCenterName: "Synthetic",
    period: { year, month },
    lastMove: updatedAt,
  })
}

suite("Income statement on isolated MongoDB replica set", () => {
  let db: Db
  let client: MongoClient
  const previousUri = process.env.MONGO_URI

  beforeAll(async () => {
    const uri = new URL(testMongoUri!)
    uri.pathname =
      "/gloria_income_statement_test_" + randomUUID().replaceAll("-", "")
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
    for (const name of [
      "churches",
      "financial_records",
      "availability_accounts_master",
      "cost_centers_master",
      "availability_accounts",
    ]) {
      await db.collection(name).deleteMany({})
    }
    await db.collection("churches").insertMany([
      { churchId, name: "Synthetic" },
      { churchId: other, name: "Other synthetic" },
    ])
    const rows: RecordFixture[] = [
      ["br-income", "R$", 100.25, "INCOME", "2026-12-01T00:00:00.000Z"],
      ["br-outgo", "R$", 40.25, "OUTGO", "2026-12-31T23:59:59.999Z"],
      ["usd-income", "US$", 30, "INCOME", "2026-12-15T00:00:00.000Z"],
      ["usd-outgo", "US$", 5.5, "OUTGO", "2026-12-15T00:00:00.000Z"],
      ["old-month", "R$", 20, "INCOME", "2026-11-01T00:00:00.000Z"],
      ["old-year", "R$", 900, "INCOME", "2025-12-01T00:00:00.000Z"],
      ["foreign", "R$", 700, "INCOME", "2026-12-15T00:00:00.000Z", other],
      [
        "pending",
        "R$",
        500,
        "INCOME",
        "2026-12-15T00:00:00.000Z",
        churchId,
        "PENDING",
      ],
      [
        "void",
        "R$",
        400,
        "INCOME",
        "2026-12-15T00:00:00.000Z",
        churchId,
        "VOID",
      ],
      [
        "no-result",
        "R$",
        300,
        "INCOME",
        "2026-12-15T00:00:00.000Z",
        churchId,
        "CLEARED",
        false,
      ],
    ]
    await db.collection("financial_records").insertMany(rows.map(record))
    // Master is accounting-period net: intentionally different from execution-date summary and current real account balance.
    await incrementAccount(churchId, "br", "R$", 200.25, "MONEY_IN")
    await incrementAccount(churchId, "br", "R$", 40.25, "MONEY_OUT")
    await incrementAccount(churchId, "usd", "US$", 30, "MONEY_IN")
    await incrementAccount(churchId, "usd", "US$", 5.5, "MONEY_OUT")
    await incrementAccount(churchId, "br", "R$", 20, "MONEY_IN", 2026, 11)
    await incrementAccount(churchId, "br", "R$", 900, "MONEY_IN", 2025, 12)
    await incrementAccount(other, "foreign-br", "R$", 700, "MONEY_IN")
    await db.collection("availability_accounts").insertOne({
      churchId,
      availabilityAccountId: "br",
      balance: 9000,
      symbol: "R$",
    })
    await incrementCenter(churchId, "R$", 40.25)
    await incrementCenter(churchId, "US$", 5.5)
    await incrementCenter(churchId, "R$", 20, 2026, 11)
    await incrementCenter(churchId, "R$", 900, 2025, 12)
    await incrementCenter(other, "R$", 700)
  })

  afterAll(async () => {
    if (db) await db.dropDatabase()
    await MongoClientFactory.closeClient()
    if (previousUri === undefined) delete process.env.MONGO_URI
    else process.env.MONGO_URI = previousUri
  })

  it("reads exact tenant/year/month from current Mongo documents, preserving distinct symbols and period net", async () => {
    const reads: CommandStartedEvent[] = []
    const monitor = (event: CommandStartedEvent) => {
      if (
        event.commandName === "find" &&
        ["availability_accounts_master", "cost_centers_master"].includes(
          event.command.find
        )
      )
        reads.push(event)
    }
    client.on("commandStarted", monitor)
    let result
    try {
      result = await useCase.execute(period)
    } finally {
      client.off("commandStarted", monitor)
    }
    expect(reads).toHaveLength(2)
    for (const read of reads) {
      expect(read.command.filter).toEqual(period)
      expect(read.command.readConcern?.level).toBe("majority")
    }
    expect(result.period).toEqual({ year: 2026, month: 12 })
    expect(
      result.summary.map(({ symbol, summary }) => ({
        symbol,
        income: summary.totalIncome,
        expenses: summary.totalExpenses,
        net: summary.netIncome,
      }))
    ).toEqual(
      expect.arrayContaining([
        { symbol: "R$", income: 100.25, expenses: 40.25, net: 60 },
        { symbol: "US$", income: 30, expenses: 5.5, net: 24.5 },
      ])
    )
    expect(result.summary).toHaveLength(2)
    expect(result.cashFlowSnapshot.availabilityAccounts.totals).toEqual(
      expect.arrayContaining([
        { symbol: "R$", total: 160, income: 200.25, expenses: 40.25 },
        { symbol: "US$", total: 24.5, income: 30, expenses: 5.5 },
      ])
    )
    expect(result.cashFlowSnapshot.availabilityAccounts.accounts).toHaveLength(
      2
    )
    expect(result.cashFlowSnapshot.costCenters.totals).toEqual(
      expect.arrayContaining([
        { symbol: "R$", total: 40.25 },
        { symbol: "US$", total: 5.5 },
      ])
    )
    expect(result.cashFlowSnapshot.costCenters.costCenters).toHaveLength(2)
    const annual = await useCase.execute({ churchId, year: 2026 })
    expect(
      annual.summary.find(({ symbol }) => symbol === "R$")?.summary.netIncome
    ).toBe(80)
    expect(
      annual.cashFlowSnapshot.availabilityAccounts.totals.find(
        ({ symbol }) => symbol === "R$"
      )?.total
    ).toBe(180)
    expect(
      annual.cashFlowSnapshot.costCenters.totals.find(
        ({ symbol }) => symbol === "R$"
      )?.total
    ).toBe(60.25)
    const foreign = await useCase.execute({ ...period, churchId: other })
    expect(
      foreign.summary.map(({ symbol, summary }) => [symbol, summary.netIncome])
    ).toEqual([["R$", 700]])
    expect(foreign.cashFlowSnapshot.availabilityAccounts.totals).toEqual([
      { symbol: "R$", total: 700, income: 700, expenses: 0 },
    ])
    expect(foreign.cashFlowSnapshot.costCenters.totals).toEqual([
      { symbol: "R$", total: 700 },
    ])
    await incrementAccount(churchId, "br", "R$", 2, "MONEY_IN")
    const fresh = await useCase.execute(period)
    expect(
      fresh.cashFlowSnapshot.availabilityAccounts.totals.find(
        ({ symbol }) => symbol === "R$"
      )?.total
    ).toBe(162)
    expect(
      fresh.summary.find(({ symbol }) => symbol === "R$")?.summary.netIncome
    ).toBe(60)
  })

  it("keeps an empty month genuinely empty and rejects invalid period or tenant without reading", async () => {
    const empty = await useCase.execute({ ...period, month: 1 })
    expect(empty.summary).toEqual([])
    expect(empty.breakdown).toEqual([])
    expect(empty.cashFlowSnapshot).toEqual({
      availabilityAccounts: { accounts: [], totals: [] },
      costCenters: { costCenters: [], totals: [] },
    })
    const reads: CommandStartedEvent[] = []
    const monitor = (event: CommandStartedEvent) => reads.push(event)
    client.on("commandStarted", monitor)
    try {
      for (const invalid of [
        { churchId: "" },
        { churchId: { $ne: null } },
        { churchId: undefined },
        { year: "2026" },
        { year: 999 },
        { year: 10000 },
        { year: 2026.5 },
        { month: "12" },
        { month: 0 },
        { month: 13 },
        { month: null },
      ]) {
        await expect(
          Reflect.apply(useCase.execute, useCase, [{ ...period, ...invalid }])
        ).rejects.toBeInstanceOf(GenericException)
      }
    } finally {
      client.off("commandStarted", monitor)
    }
    expect(reads).toHaveLength(0)
  })

  it("fails closed for missing/invalid currency instead of fabricating R$ from any of the three sources", async () => {
    const accountDocs = db.collection("availability_accounts_master")
    const centerDocs = db.collection("cost_centers_master")
    const records = db.collection("financial_records")
    const accountFilter = {
      ...period,
      "availabilityAccount.availabilityAccountId": "br",
    }
    for (const invalid of [null, "", " US$", 7]) {
      await accountDocs.updateOne(accountFilter, {
        $set: { "availabilityAccount.symbol": invalid },
      })
      await expect(useCase.execute(period)).rejects.toBeInstanceOf(
        GenericException
      )
      await accountDocs.updateOne(accountFilter, {
        $set: { "availabilityAccount.symbol": "R$" },
      })
      await centerDocs.updateOne(
        { ...period, symbol: "R$" },
        { $set: { symbol: invalid } }
      )
      await expect(useCase.execute(period)).rejects.toBeInstanceOf(
        GenericException
      )
      await centerDocs.updateOne(
        { ...period, symbol: invalid },
        { $set: { symbol: "R$" } }
      )
      await records.updateOne(
        { financialRecordId: "br-income" },
        { $set: { "availabilityAccount.symbol": invalid } }
      )
      await expect(useCase.execute(period)).rejects.toBeInstanceOf(
        GenericException
      )
      await records.updateOne(
        { financialRecordId: "br-income" },
        { $set: { "availabilityAccount.symbol": "R$" } }
      )
    }
    await records.updateOne(
      { financialRecordId: "br-income" },
      { $unset: { "availabilityAccount.symbol": "" } }
    )
    await expect(useCase.execute(period)).rejects.toBeInstanceOf(
      GenericException
    )
  })

  it("does not interpret a malformed master amount as zero or convert its type", async () => {
    const accountDocs = db.collection("availability_accounts_master")
    const centerDocs = db.collection("cost_centers_master")
    const accountFilter = {
      ...period,
      "availabilityAccount.availabilityAccountId": "br",
    }
    for (const invalid of [null, "200.25", Number.NaN]) {
      await accountDocs.updateOne(accountFilter, {
        $set: { totalInput: invalid },
      })
      await expect(useCase.execute(period)).rejects.toBeInstanceOf(
        GenericException
      )
    }
    await accountDocs.updateOne(accountFilter, { $set: { totalInput: 200.25 } })
    await centerDocs.updateOne(
      { ...period, symbol: "R$" },
      { $set: { total: null } }
    )
    await expect(useCase.execute(period)).rejects.toBeInstanceOf(
      GenericException
    )
  })

  it("preserves numeric query strings of the REST consumer and rejects repeated period values", async () => {
    const { FinanceReportsController } =
      await import("@/Reports/infrastructure/http/controllers/FinanceReports.controller")
    const controller = new FinanceReportsController()
    const response = {
      status: mock(() => response),
      json: mock((_payload: unknown) => undefined),
      send: mock((_payload: unknown) => undefined),
    }
    await Reflect.apply(controller.incomeStatement, controller, [
      { churchId, year: "2026", month: "12" },
      response,
    ])
    expect(response.status).toHaveBeenCalledWith(200)
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({ period: { year: 2026, month: 12 } })
    )
    response.status.mockClear()
    response.json.mockClear()
    await Reflect.apply(controller.incomeStatement, controller, [
      { churchId, year: "2026", month: ["12", "11"] },
      response,
    ])
    expect(response.status).toHaveBeenCalledWith(400)
    expect(response.json).not.toHaveBeenCalled()
    expect(response.send).toHaveBeenCalledWith(
      expect.objectContaining({ code: "generic_exception" })
    )
  })

  it("provisions non-Atlas period indexes and the existing availability search still yields exact period results", async () => {
    for (const name of [
      "availability_accounts_master",
      "cost_centers_master",
    ]) {
      const indexes = await db.collection(name).listIndexes().toArray()
      expect(indexes).toContainEqual(
        expect.objectContaining({
          name: "idx_church_year_month",
          key: { churchId: 1, year: 1, month: 1 },
        })
      )
    }
    const searched = await accounts.search(churchId, 12, 2026)
    expect(searched).toHaveLength(2)
    expect(searched?.map((row) => row.toPrimitives().churchId)).toEqual([
      churchId,
      churchId,
    ])
  })
})
