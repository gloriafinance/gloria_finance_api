import { describe, expect, it, mock } from "bun:test"
import { SearchAvailabilityAccountByChurchId } from "@/FinanceConfig/applications/availabilityAccount/SearchAvailabilityAccountByChurchId"
import type { IAvailabilityAccountRepository } from "@/FinanceConfig/domain"

describe("Search availability account by church", () => {
  it("queries the active tenant catalog with its complete-result limit", async () => {
    const many = mock(async () => [])
    const search = new SearchAvailabilityAccountByChurchId(
      { many } as unknown as IAvailabilityAccountRepository
    )
    expect(await search.execute("church-a")).toEqual([])
    expect(many).toHaveBeenCalledWith(
      { churchId: "church-a", active: true },
      { limit: 1001 }
    )
  })
})
