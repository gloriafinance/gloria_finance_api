import { afterAll, beforeAll, describe, expect, it, mock } from "bun:test"
import { randomUUID } from "node:crypto"
import {
  MongoClientFactory,
  Criteria,
  Filters,
  Order,
  OrderTypes,
} from "@abejarano/ts-mongodb-criteria"
import type { Db } from "mongodb"
import { FinanceRecordMongoRepository } from "@/Financial/infrastructure/persistence/FinanceRecordMongoRepository"
import { FetchingFinanceRecord } from "@/Financial/applications/financeRecord/FetchingFinanceRecord"
import { GenerateFinanceRecordReport } from "@/Financial/applications/financeRecord/GenerateFinanceRecordReport"
import { ChurchMongoRepository } from "@/Church/infrastructure/persistence/ChurchMongoRepository"
import type { GeneratePDFAdapter } from "@/Shared/adapter/GeneratePDF.adapter"
import { GenericException } from "@/Shared/domain"
import { PrepareFinanceRecordCriteria } from "@/Financial/applications/financeRecord/ListFilters"
import { ConceptType, FinancialRecordStatus } from "@/Financial/domain"

const testMongoUri = process.env.MONGO_TEST_URI
const suite = testMongoUri ? describe : describe.skip

const churchId = "church-a"
const request = {
  churchId,
  startDate: "2026-12-01",
  endDate: "2026-12-31",
  page: 1,
  perPage: 2,
}

function record(
  id: string,
  date: string,
  options: {
    churchId?: string
    symbol?: string
    type?: ConceptType
    status?: FinancialRecordStatus
    accountId?: string
  } = {}
) {
  return {
    financialRecordId: id,
    churchId: options.churchId ?? churchId,
    date: new Date(date),
    amount: 20.25,
    type: options.type ?? ConceptType.INCOME,
    status: options.status ?? FinancialRecordStatus.CLEARED,
    financialConcept: {
      financialConceptId: "concept-a",
      name: "Synthetic concept",
      type: options.type ?? ConceptType.INCOME,
    },
    availabilityAccount: {
      availabilityAccountId: options.accountId ?? "account-a",
      accountName: "Synthetic account",
      symbol: options.symbol ?? "R$",
      accountType: "CASH",
    },
    source: "MANUAL",
    createdBy: "synthetic-actor",
    reference: { type: "synthetic", entityId: "synthetic-ref" },
  }
}

suite("Financial record list on an isolated MongoDB replica set", () => {
  let db: Db
  const previousUri = process.env.MONGO_URI
  const useCase = new FetchingFinanceRecord(
    FinanceRecordMongoRepository.getInstance()
  )

  beforeAll(async () => {
    const uri = new URL(testMongoUri!)
    uri.pathname =
      "/gloria_finance_record_test_" + randomUUID().replaceAll("-", "")
    uri.searchParams.set("readPreference", "primary")
    uri.searchParams.set("readConcernLevel", "majority")
    uri.searchParams.set("w", "majority")
    process.env.MONGO_URI = uri.toString()
    const client = await MongoClientFactory.createClient()
    db = client.db()
    expect((await db.admin().command({ hello: 1 })).setName).toBeDefined()
    await db.collection("financial_records").insertMany([
      record("previous", "2026-11-30T23:59:59.999Z"),
      record("first", "2026-12-01T00:00:00.000Z"),
      record("income-usd", "2026-12-15T12:00:00.000Z", {
        symbol: "$",
        accountId: "account-usd",
      }),
      record("pending", "2026-12-31T23:59:30.000Z", {
        status: FinancialRecordStatus.PENDING,
      }),
      record("void", "2026-12-31T23:59:59.999Z", {
        type: ConceptType.OUTGO,
        status: FinancialRecordStatus.VOID,
      }),
      record("next", "2027-01-01T00:00:00.000Z"),
      record("foreign", "2026-12-31T23:59:59.999Z", {
        churchId: "church-a-other",
        symbol: "$",
      }),
    ])
  })

  afterAll(async () => {
    if (db) await db.dropDatabase()
    await MongoClientFactory.closeClient()
    if (previousUri === undefined) delete process.env.MONGO_URI
    else process.env.MONGO_URI = previousUri
  })

  it("uses exact church and complete inclusive UTC days, preserves date DESC and paginates the actual repository", async () => {
    const first = await useCase.execute(request)
    expect(first.count).toBe(4)
    expect(first.nextPag).toBe(2)
    expect(first.results.map((row) => row.getFinancialRecordId())).toEqual([
      "void",
      "pending",
    ])
    expect(first.results.map((row) => row.getStatus())).toEqual([
      FinancialRecordStatus.VOID,
      FinancialRecordStatus.PENDING,
    ])
    expect(first.results.every((row) => row.getChurchId() === churchId)).toBe(
      true
    )

    const second = await useCase.execute({ ...request, page: 2 })
    expect(second.count).toBe(4)
    expect(second.nextPag).toBeNull()
    expect(second.results.map((row) => row.getFinancialRecordId())).toEqual([
      "income-usd",
      "first",
    ])
    expect(
      second.results.map((row) => row.getAvailabilityAccount().symbol)
    ).toEqual(["$", "R$"])
    const outside = await useCase.execute({ ...request, page: 3 })
    expect(outside).toEqual({ count: 4, nextPag: null, results: [] })
  })

  it("excludes an ambiguous tenant array from both page and count, even when outside the first page; preserves export and rejects unsupported list options", async () => {
    const records = db.collection("financial_records")
    const repo = FinanceRecordMongoRepository.getInstance()
    await records.insertOne({
      ...record("foreign-array", "2026-12-01T00:00:00.000Z"),
      churchId: [churchId, "church-a-other"],
      amount: 9999,
      description: "ambiguous row must not export",
    })
    try {
      const first = await useCase.execute(request)
      expect(first.count).toBe(4)
      expect(first.nextPag).toBe(2)
      expect(first.results.map((row) => row.getFinancialRecordId())).toEqual([
        "void",
        "pending",
      ])
      const second = await useCase.execute({ ...request, page: 2 })
      expect(second.count).toBe(4)
      expect(second.nextPag).toBeNull()
      expect(second.results.map((row) => row.getFinancialRecordId())).toEqual([
        "income-usd",
        "first",
      ])
      expect(
        second.results.every((row) => typeof row.getId() === "string")
      ).toBe(true)
      const other = await useCase.execute({
        ...request,
        churchId: "church-a-other",
      })
      expect(other.count).toBe(1)
      expect(other.results.map((row) => row.getFinancialRecordId())).toEqual([
        "foreign",
      ])

      const csv = mock(
        async (_rows: unknown[], _headers: string[], _name: string) => ({
          path: "/synthetic/never-written.csv",
          filename: "synthetic.csv",
        })
      )
      await new GenerateFinanceRecordReport(
        ChurchMongoRepository.getInstance(),
        repo,
        {} as GeneratePDFAdapter,
        { export: csv }
      ).execute({ ...request, format: "csv", lang: "pt-BR" })
      expect(csv).toHaveBeenCalledTimes(1)
      expect(csv.mock.calls[0]?.[0]).toHaveLength(4)
      expect(JSON.stringify(csv.mock.calls[0]?.[0])).not.toContain(
        "ambiguous row"
      )
      expect(JSON.stringify(csv.mock.calls[0]?.[0])).not.toContain("9999")

      await expect(
        repo.list(
          new Criteria(
            Filters.fromValues([]),
            Order.fromValues("date", OrderTypes.DESC),
            2,
            1
          )
        )
      ).rejects.toBeInstanceOf(GenericException)
      const validCriteria = PrepareFinanceRecordCriteria(request)
      await expect(
        repo.list(validCriteria, {
          joins: [
            {
              from: "churches",
              as: "church",
              on: [{ localField: "churchId", foreignField: "churchId" }],
            },
          ],
        })
      ).rejects.toBeInstanceOf(GenericException)
    } finally {
      await records.deleteOne({ financialRecordId: "foreign-array" })
    }
  })

  it("handles one-sided filters, exact optional account and concept/type, and a different tenant without leaking rows", async () => {
    const sameDay = await useCase.execute({
      ...request,
      startDate: "2026-12-31",
      perPage: 20,
    })
    expect(sameDay.results.map((row) => row.getFinancialRecordId())).toEqual([
      "void",
      "pending",
    ])
    const fromOnly = await useCase.execute({
      churchId,
      startDate: "2026-12-31",
      page: 1,
      perPage: 20,
    })
    expect(fromOnly.results.map((row) => row.getFinancialRecordId())).toEqual([
      "next",
      "void",
      "pending",
    ])
    const toOnly = await useCase.execute({
      churchId,
      endDate: "2026-12-01",
      page: 1,
      perPage: 20,
    })
    expect(toOnly.results.map((row) => row.getFinancialRecordId())).toEqual([
      "first",
      "previous",
    ])
    const filtered = await useCase.execute({
      ...request,
      financialConceptId: "concept-a",
      availabilityAccountId: "account-usd",
      conceptType: ConceptType.INCOME,
      referenceType: "synthetic",
      referenceEntityId: "synthetic-ref",
    })
    expect(filtered.count).toBe(1)
    expect(filtered.results[0]?.getFinancialRecordId()).toBe("income-usd")
    const foreign = await useCase.execute({
      ...request,
      churchId: "church-a-other",
    })
    expect(foreign.count).toBe(1)
    expect(foreign.results[0]?.getFinancialRecordId()).toBe("foreign")
    expect(
      await useCase.execute({ ...request, churchId: "church-missing" })
    ).toEqual({
      count: 0,
      nextPag: null,
      results: [],
    })
  })

  it("keeps HTTP calendar and numeric query strings working and overrides a client tenant with the authenticated tenant", async () => {
    const { FinancialRecordController } =
      await import("@/Financial/infrastructure/http/controllers/FinancialRecord.controller")
    const controller = new FinancialRecordController()
    const response = {
      status: mock(() => response),
      send: mock((_payload: unknown) => undefined),
    }
    const auth = { auth: { churchId } }
    const query = {
      churchId: "church-a-other",
      startDate: "2026-12-31",
      endDate: "2026-12-31",
      page: "1",
      perPage: "20",
    }
    await Reflect.apply(controller.fetching, controller, [
      query,
      response,
      auth,
    ])
    expect(response.status).toHaveBeenCalledWith(200)
    expect(response.send).toHaveBeenCalledWith(
      expect.objectContaining({
        count: 2,
        results: [
          expect.objectContaining({ financialRecordId: "void", churchId }),
          expect.objectContaining({ financialRecordId: "pending", churchId }),
        ],
      })
    )
    response.status.mockClear()
    response.send.mockClear()
    await Reflect.apply(controller.fetching, controller, [
      { ...query, page: ["1", "2"] },
      response,
      auth,
    ])
    expect(response.status).toHaveBeenCalledWith(400)
    expect(response.send).toHaveBeenCalledWith(
      expect.objectContaining({ code: "generic_exception" })
    )
  })
})
