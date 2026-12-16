import { describe, expect, it, jest } from "bun:test"
import { UpdateAvailabilityAccount } from "@/FinanceConfig/applications/availabilityAccount/UpdateAvailabilityAccount"

describe("UpdateAvailabilityAccount", () => {
  it("updates only administrative fields instead of rewriting the account balance", async () => {
    const repository = {
      updateAdminInfo: jest.fn().mockResolvedValue(undefined),
      one: jest.fn(),
      upsert: jest.fn(),
    }
    const request = {
      availabilityAccountId: "account-1",
      churchId: "church-1",
      accountName: "Main account",
      active: false,
    }

    await new UpdateAvailabilityAccount(repository as never).execute(request)

    expect(repository.updateAdminInfo).toHaveBeenCalledWith(request)
    expect(repository.one).not.toHaveBeenCalled()
    expect(repository.upsert).not.toHaveBeenCalled()
  })
})
