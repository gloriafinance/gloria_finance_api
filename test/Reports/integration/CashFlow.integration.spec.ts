import { afterAll, beforeAll, beforeEach, describe, expect, it, mock } from "bun:test"
import { randomUUID } from "node:crypto"
import { MongoClientFactory } from "@abejarano/ts-mongodb-criteria"
import {
  Decimal128,
  Double,
  Int32,
  Long,
  type CommandStartedEvent,
  type Db,
  type Document,
  type MongoClient,
} from "mongodb"
import { CashFlow } from "@/Reports/applications/CashFlow"
import type { CashFlowFilters } from "@/Reports/domain"
import { CashFlowMongoRepository } from "@/Reports/infrastructure/persistence/CashFlowMongoRepository"
import { GenericException } from "@/Shared/domain"
import { mapCashFlowReportToResponse } from "@/Reports/infrastructure/http/mappers/CashFlowResponse.mapper"
import { GenerateCashFlowReportExport } from "@/Reports/applications/GenerateCashFlowReportExport"
import { ChurchMongoRepository } from "@/Church/infrastructure/persistence/ChurchMongoRepository"
import { AvailabilityAccountMongoRepository } from "@/FinanceConfig/infrastructure/presistence/AvailabilityAccountMongoRepository"
import type { GeneratePDFAdapter } from "@/Shared/adapter/GeneratePDF.adapter"
import { XLSExportAdapter } from "@/Shared/adapter/XLSExportAdapter"
import { unlink } from "node:fs/promises"

const testMongoUri = process.env.MONGO_TEST_URI
const suite = testMongoUri ? describe : describe.skip
const churchId = "cash-synthetic"
const otherChurch = "cash-synthetic-other"
const filters: CashFlowFilters = {
  churchId,
  symbol: "R$",
  startDate: new Date("2026-12-01T00:00:00.000Z"),
  endDate: new Date("2026-12-31T23:59:59.999Z"),
  groupBy: "day",
  includeProjection: false,
}
const repository = CashFlowMongoRepository.getInstance()
const useCase = new CashFlow(repository)
const before = "2026-11-30T23:59:59.999Z"
const first = "2026-12-01T00:00:00.000Z"
const last = "2026-12-31T23:59:59.999Z"
const after = "2027-01-01T00:00:00.000Z"

function record(
  id: string,
  date: string,
  amount: unknown,
  overrides: Document = {}
): Document {
  return {
    financialRecordId: id,
    churchId,
    date: new Date(date),
    amount,
    type: "INCOME",
    status: "CLEARED",
    availabilityAccount: {
      symbol: "R$",
      accountType: "BANK",
      availabilityAccountId: "synthetic-account",
    },
    financialConcept: { affectsCashFlow: true },
    costCenter: { costCenterId: "synthetic-center" },
    ...overrides,
  }
}

suite("Cash flow using an isolated MongoDB replica set", () => {
  let db: Db
  let client: MongoClient
  const previousUri = process.env.MONGO_URI

  beforeAll(async () => {
    const uri = new URL(testMongoUri!)
    uri.pathname = "/gloria_cashflow_test_" + randomUUID().replaceAll("-", "")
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
    const records = db.collection("financial_records")
    await records.deleteMany({})
    await records.insertMany([
      record("opening-in", before, 100),
      record("opening-out", before, 10, { type: "OUTGO" }),
      record("first", first, 100.25),
      record("initial", first, 25, { type: "INIT_BALANCE" }),
      record("last", last, 40.25, { type: "PURCHASE", status: "RECONCILED" }),
      record("last-out", last, 10, { type: "OUTGO" }),
      record("after", after, 2500),
      record("epoch", "1970-01-01T00:00:00.000Z", 999),
      record("other-currency-opening", before, 200, {
        availabilityAccount: { symbol: "US$" },
      }),
      record("other-currency", first, 300, {
        availabilityAccount: { symbol: "US$" },
      }),
      record("other-tenant", first, 1000, { churchId: otherChurch }),
      record("other-tenant-opening", before, 1000, { churchId: otherChurch }),
      record("array-tenant", first, 9999, {
        churchId: [churchId, otherChurch],
      }),
      record("pending", first, 2000, { status: "PENDING" }),
      record("void", first, 3000, { status: "VOID" }),
      record("reversal", first, -3000, { status: "VOID", type: "REVERSAL" }),
      record("no-flow", first, 4000, {
        financialConcept: { affectsCashFlow: false },
      }),
    ])
  })

  afterAll(async () => {
    await db?.dropDatabase()
    await MongoClientFactory.closeClient()
    if (previousUri === undefined) delete process.env.MONGO_URI
    else process.env.MONGO_URI = previousUri
  })

  it("uses exact tenant and currency, UTC execution day boundaries, realized statuses and no forecast", async () => {
    const report = await useCase.execute(filters)
    expect(report.summary).toEqual({
      openingBalance: 90,
      entries: 125.25,
      exits: 50.25,
      net: 75,
      closingBalance: 165,
    })
    expect(report.series).toEqual([
      {
        period: new Date(first),
        entries: 125.25,
        exits: 0,
        net: 125.25,
        runningBalance: 215.25,
      },
      {
        period: new Date("2026-12-31T00:00:00.000Z"),
        entries: 0,
        exits: 50.25,
        net: -50.25,
        runningBalance: 165,
      },
    ])
    expect(report.projection).toEqual({
      status: "unavailable",
      historicalMonthCount: 0,
      buckets: [],
    })
    const usd = await useCase.execute({ ...filters, symbol: "US$" })
    expect(usd.summary).toEqual({
      openingBalance: 200,
      entries: 300,
      exits: 0,
      net: 300,
      closingBalance: 500,
    })
    const other = await useCase.execute({ ...filters, churchId: otherChurch })
    expect(other.summary.closingBalance).toBe(2000)
    const empty = await useCase.execute({ ...filters, symbol: "EUR" })
    expect(empty.summary).toEqual({
      openingBalance: 0,
      entries: 0,
      exits: 0,
      net: 0,
      closingBalance: 0,
    })
    expect(empty.series).toEqual([])
    const details = await repository.getCashFlowBucketDetails(filters)
    expect(details.map((row) => row.financialRecordId)).toEqual([
      "first",
      "initial",
      "last",
      "last-out",
    ])
  })

  it("preserves Sunday UTC weeks and calendar months with sparse activity buckets", async () => {
    const weekly = await useCase.execute({ ...filters, groupBy: "week" })
    expect(weekly.series.map((row) => row.period.toISOString())).toEqual([
      "2026-11-29T00:00:00.000Z",
      "2026-12-27T00:00:00.000Z",
    ])
    const monthly = await useCase.execute({ ...filters, groupBy: "month" })
    expect(monthly.series).toEqual([
      {
        period: new Date(first),
        entries: 125.25,
        exits: 50.25,
        net: 75,
        runningBalance: 165,
      },
    ])
    expect(monthly.summary).toEqual(weekly.summary)
    const projected = await useCase.execute({
      ...filters,
      groupBy: "month",
      includeProjection: true,
      projectionBuckets: 2,
    })
    expect(projected.summary).toEqual(monthly.summary)
    expect(projected.projection.buckets).toHaveLength(2)
    expect(projected.projection.buckets[0]?.period.toISOString()).toBe(
      "2027-01-01T00:00:00.000Z"
    )
  })

  it("rejects missing/invalid input, rather than broadening to all tenants or symbols", async () => {
    for (const invalid of [
      { churchId: "" },
      { churchId: undefined },
      { churchId: [churchId] },
      { symbol: "" },
      { symbol: undefined },
      { symbol: null },
      { symbol: " R$" },
      { symbol: ["R$"] },
      { startDate: new Date(NaN) },
      { startDate: "2026-12-01" },
      { startDate: new Date(after) },
      { groupBy: "quarter" },
    ]) {
      await expect(
        useCase.execute({ ...filters, ...invalid } as CashFlowFilters)
      ).rejects.toBeInstanceOf(GenericException)
    }
  })

  it("rejects invalid BSON amounts in opening, period and details without ignoring rows", async () => {
    const records = db.collection("financial_records")
    const invalidValues = [
      null,
      undefined,
      "10",
      [10],
      {},
      true,
      NaN,
      Infinity,
      -Infinity,
      Decimal128.fromString("10.0"),
      Long.MAX_VALUE,
    ]
    for (const value of invalidValues) {
      const row = record("bad-amount", first, value)
      if (value === undefined) delete row.amount
      await records.insertOne(row)
      await expect(useCase.execute(filters)).rejects.toBeInstanceOf(
        GenericException
      )
      await expect(
        repository.getCashFlowBucketDetails(filters)
      ).rejects.toBeInstanceOf(GenericException)
      await records.updateOne(
        { financialRecordId: "bad-amount" },
        { $set: { date: new Date(before) } }
      )
      await expect(useCase.execute(filters)).rejects.toBeInstanceOf(
        GenericException
      )
      await records.deleteOne({ financialRecordId: "bad-amount" })
    }
    await records.insertMany([
      record("valid-int", first, new Int32(3)),
      record("valid-double", first, new Double(1.5)),
      record("valid-long", first, Long.fromNumber(5)),
      record("bad-other-currency", first, "not a number", {
        availabilityAccount: { symbol: "US$" },
      }),
      record("bad-other-tenant", first, null, { churchId: otherChurch }),
    ])
    expect((await useCase.execute(filters)).summary.entries).toBe(134.75)
    await expect(
      useCase.execute({ ...filters, symbol: "US$" })
    ).rejects.toBeInstanceOf(GenericException)
    await records.insertMany([
      record("overflow-1", first, 1e308),
      record("overflow-2", first, 1e308),
    ])
    await expect(useCase.execute(filters)).rejects.toBeInstanceOf(
      GenericException
    )
  })

  it("rejects unknown currency in eligible records in both opening and period, but not in excluded movements", async () => {
    const records = db.collection("financial_records")
    for (const value of [
      null,
      undefined,
      "",
      " ",
      " R$",
      "R$\ufeff",
      ["R$"],
      3,
      {},
    ]) {
      const account = value === undefined ? {} : { symbol: value }
      await records.insertOne(
        record("bad-symbol", first, 1, { availabilityAccount: account })
      )
      await expect(useCase.execute(filters)).rejects.toBeInstanceOf(
        GenericException
      )
      await expect(
        repository.getCashFlowBucketDetails(filters)
      ).rejects.toBeInstanceOf(GenericException)
      await records.updateOne(
        { financialRecordId: "bad-symbol" },
        { $set: { date: new Date(before) } }
      )
      await expect(useCase.execute(filters)).rejects.toBeInstanceOf(
        GenericException
      )
      await records.deleteOne({ financialRecordId: "bad-symbol" })
    }
    await records.insertMany([
      record("foreign-invalid", first, null, {
        churchId: otherChurch,
        availabilityAccount: {},
      }),
      record("void-invalid", first, null, {
        status: "VOID",
        availabilityAccount: {},
      }),
      record("pending-invalid", first, null, {
        status: "PENDING",
        availabilityAccount: {},
      }),
      record("no-flow-invalid", first, null, {
        financialConcept: { affectsCashFlow: false },
        availabilityAccount: {},
      }),
      record("future-invalid", after, null, { availabilityAccount: {} }),
    ])
    expect((await useCase.execute(filters)).summary.closingBalance).toBe(165)
  })

  it("excludes only legacy missing currencies, preserves known history, coverage, details and exports", async () => {
    const records = db.collection("financial_records")
    const missing = { availabilityAccountId: "legacy-account", accountType: "CASH" }
    const knownDate = "2025-12-15T00:00:00.000Z"
    const legacyDate = "2025-12-31T23:59:59.999Z"
    await records.insertMany([
      record("known-history", knownDate, 25),
      record("known-other-history", knownDate, 60, { availabilityAccount: { symbol: "US$" } }),
      record("legacy-missing", legacyDate, 500, { availabilityAccount: missing }),
      record("legacy-orphan", "2025-12-20T00:00:00.000Z", "ignored amount", { availabilityAccount: missing, status: "RECONCILED" }),
      record("legacy-foreign", legacyDate, 5, { availabilityAccount: missing, churchId: otherChurch }),
      record("legacy-pending", legacyDate, 5, { availabilityAccount: missing, status: "PENDING" }),
      record("legacy-void", legacyDate, 5, { availabilityAccount: missing, status: "VOID" }),
      record("legacy-no-flow", legacyDate, 5, { availabilityAccount: missing, financialConcept: { affectsCashFlow: false } }),
    ])
    const report = await useCase.execute(filters)
    expect(report.summary).toEqual({ openingBalance: 115, entries: 125.25, exits: 50.25, net: 75, closingBalance: 190 })
    expect(report.coverage).toEqual({ excludedLegacyMissingSymbolBeforeStart: 2, excludedLegacyMissingSymbolInRange: 0 })
    expect((await useCase.execute({ ...filters, symbol: "US$" })).summary.openingBalance).toBe(260)
    expect((await useCase.execute({ ...filters, churchId: otherChurch })).coverage).toEqual({ excludedLegacyMissingSymbolBeforeStart: 1, excludedLegacyMissingSymbolInRange: 0 })
    const history = { ...filters, startDate: new Date("2025-12-01T00:00:00.000Z"), endDate: new Date(legacyDate), includeProjection: true }
    const historical = await useCase.execute(history)
    expect(historical.coverage).toEqual({ excludedLegacyMissingSymbolBeforeStart: 0, excludedLegacyMissingSymbolInRange: 2 })
    expect(historical.summary).toEqual({ openingBalance: 0, entries: 25, exits: 0, net: 25, closingBalance: 25 })
    expect(historical.series).toHaveLength(1)
    expect(historical.series[0]?.period).toEqual(new Date(knownDate))
    expect(historical.projection.buckets[0]?.projectedEntries).toBe(25)
    expect((await repository.getCashFlowBucketDetails(history)).map(r => r.financialRecordId)).toEqual(["known-history"])
    for (const lang of ["es", "pt-BR"])
      expect(mapCashFlowReportToResponse(historical, history, new Date(), lang).messages).toEqual(expect.arrayContaining([expect.stringContaining("2026")]))
    const pdf = {
      htmlTemplate: mock((_template: string, _data: unknown, _lang: string) => pdf),
      toPDF: mock(async () => "synthetic.pdf"),
    }
    const exporter = new GenerateCashFlowReportExport(
      ChurchMongoRepository.getInstance(),
      AvailabilityAccountMongoRepository.getInstance(),
      repository,
      pdf as unknown as GeneratePDFAdapter,
      new XLSExportAdapter()
    )
    await exporter.execute({ ...history, format: "pdf", lang: "es" })
    expect(pdf.htmlTemplate).toHaveBeenCalledWith("financial/cash-flow-report", expect.objectContaining({
      summary: historical.summary,
      messages: expect.arrayContaining([expect.stringContaining("2026")]),
    }), "es")
    const csv = await exporter.execute({ ...history, includeProjection: false, format: "csv", lang: "es" })
    try {
      const lines = (await Bun.file(csv.path).text()).split("\n")
      expect(lines).toEqual([
        '"Section";"Period";"Entries";"Exits";"Net";"Balance";"Status"',
        '"REALIZED";"2025-12-15T00:00:00.000Z";"25";"0";"25";"25";"available"',
      ])
    } finally { await unlink(csv.path) }
    // The cutoff is UTC; explicit null or malformed symbol is not missing.
    for (const [date, account] of [
      ["2026-01-01T00:00:00.000Z", missing],
      [legacyDate, { symbol: null }],
      [legacyDate, { symbol: ["R$"] }],
      [legacyDate, { symbol: "" }],
      [legacyDate, { symbol: " R$" }],
      [legacyDate, []],
    ] as const) {
      await records.insertOne(record("invalid-legacy", date, 1, { availabilityAccount: account }))
      await expect(useCase.execute(filters)).rejects.toBeInstanceOf(GenericException)
      await records.deleteOne({ financialRecordId: "invalid-legacy" })
    }
  })

  it("executes only the three existing historical aggregates using tenant/status/date indexes", async () => {
    await useCase.execute(filters) // warm existing indexes
    const records = db.collection("financial_records")
    await records.insertMany(
      Array.from({ length: 2000 }, (_, i) =>
        record("foreign-" + i, first, 100, { churchId: "bulk-foreign" })
      )
    )
    const pipelines: Document[][] = []
    const monitor = (event: CommandStartedEvent) => {
      if (
        event.commandName === "aggregate" &&
        event.command.aggregate === "financial_records"
      ) {
        pipelines.push(event.command.pipeline)
      }
    }
    client.on("commandStarted", monitor)
    try {
      expect((await useCase.execute(filters)).summary.closingBalance).toBe(165)
    } finally {
      client.off("commandStarted", monitor)
    }
    expect(pipelines).toHaveLength(3)
    for (const pipeline of pipelines) {
      const explanation = await records
        .aggregate(pipeline)
        .explain("executionStats")
      const cursor = explanation.stages?.[0]?.$cursor ?? explanation
      expect(JSON.stringify(cursor.queryPlanner.winningPlan)).toContain(
        "IXSCAN"
      )
      expect(JSON.stringify(cursor.queryPlanner.winningPlan)).toContain(
        churchId
      )
      expect(cursor.executionStats.totalDocsExamined).toBeLessThan(40)
      console.info(
        "Cash-flow explain",
        JSON.stringify({
          docsExamined: cursor.executionStats.totalDocsExamined,
          keysExamined: cursor.executionStats.totalKeysExamined,
          returned: cursor.executionStats.nReturned,
        })
      )
    }
  })
})
