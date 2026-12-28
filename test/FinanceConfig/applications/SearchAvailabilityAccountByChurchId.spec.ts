import { describe, expect, it } from "bun:test"
import { SearchAvailabilityAccountByChurchId } from "@/FinanceConfig/applications/availabilityAccount/SearchAvailabilityAccountByChurchId"
import type { IAvailabilityAccountRepository } from "@/FinanceConfig/domain"
import { GenericException } from "@/Shared/domain"

describe("Search availability account by church", () => {
  it("rejects malformed tenant before a repository read", async () => {
    let calls = 0
    const repository = {
      many: async () => {
        calls++
        return []
      },
    } as unknown as IAvailabilityAccountRepository
    const search = new SearchAvailabilityAccountByChurchId(repository)
    for (const invalid of ["", " ", undefined, null, [], { $ne: null }]) {
      await expect(
        Reflect.apply(search.execute, search, [invalid])
      ).rejects.toBeInstanceOf(GenericException)
    }
    expect(calls).toBe(0)
    expect(await search.execute("church-a")).toEqual([])
    expect(calls).toBe(1)
  })
})
