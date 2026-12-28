import { describe, expect, it } from "bun:test"
import { PrepareFinanceRecordCriteria } from "@/Financial/applications/financeRecord/ListFilters"
import { FetchingFinanceRecord } from "@/Financial/applications/financeRecord/FetchingFinanceRecord"
import type { IFinancialRecordRepository } from "@/Financial/domain/interfaces"
import { GenericException } from "@/Shared/domain"

const request = {
  churchId: "church-a",
  page: 1,
  perPage: 20,
  startDate: "2026-12-01",
  endDate: "2026-12-31",
}

describe("Financial record listing criteria", () => {
  it("rejects invalid tenant, calendar dates, date order and non-numeric or unsafe pagination before issuing a query", async () => {
    let calls = 0
    const repo = {
      list: async () => {
        calls++
        return { count: 0, nextPag: null, results: [] }
      },
    } as unknown as IFinancialRecordRepository
    const useCase = new FetchingFinanceRecord(repo)
    for (const invalid of [
      { churchId: "" },
      { churchId: " " },
      { churchId: undefined },
      { churchId: { $ne: null } },
      { startDate: "2026-12-01T00:00:00Z" },
      { startDate: "2026-02-30" },
      { endDate: "2026-02-29" },
      { endDate: "2026-11-30" },
      { endDate: "" },
      { endDate: null },
      { endDate: ["2026-12-31"] },
      { page: "1" },
      { page: 0 },
      { perPage: 0 },
      { perPage: 1.5 },
      { page: Number.MAX_SAFE_INTEGER, perPage: 2 },
    ]) {
      await expect(
        Reflect.apply(useCase.execute, useCase, [{ ...request, ...invalid }])
      ).rejects.toBeInstanceOf(GenericException)
    }
    expect(calls).toBe(0)
  })

  it("accepts a valid leap day and the existing optional REST filters", () => {
    const criteria = PrepareFinanceRecordCriteria({
      churchId: "church-a",
      page: 1,
      perPage: 1000,
      startDate: "2028-02-29",
    })
    expect(criteria.limit).toBe(1000)
    expect(criteria.currentPage).toBe(1)
  })
})
