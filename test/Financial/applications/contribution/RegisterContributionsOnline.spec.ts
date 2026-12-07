import { describe, expect, it, jest } from "bun:test"
import { RegisterContributionsOnline } from "@/Financial/applications"
import { FinancialConcept } from "@/Financial/domain"

function concept() {
  return FinancialConcept.fromPrimitives({
    financialConceptId: "concept-1",
    name: "Tithe",
    description: "Tithe",
    active: true,
    type: "INCOME",
    statementCategory: "INCOME",
    churchId: "church-1",
    createdAt: "2026-01-01T00:00:00.000Z",
    affectsCashFlow: true,
    affectsResult: true,
    affectsBalance: false,
    isOperational: true,
  })
}

function setup(existing?: { contributionId: string }) {
  const contributions = {
    one: jest.fn().mockResolvedValue(existing),
    upsert: jest.fn(),
  }
  const storage = { uploadFile: jest.fn() }
  const financialYears = {
    one: jest.fn().mockResolvedValue({ isClosed: () => false }),
  }
  const useCase = new RegisterContributionsOnline(
    contributions as never,
    storage as never,
    financialYears as never
  )
  const member = {
    getMemberId: () => "member-1",
    getName: () => "Ana",
    getChurch: () => ({ churchId: "church-1", name: "Church" }),
  }
  const params = {
    amount: 100,
    paidAt: "2026-11-10T12:00:00.000Z",
    bankTransferReceipt: "voucher-1",
    financialRecordId: "financial-record-1",
  }

  return { useCase, contributions, member, params }
}

describe("RegisterContributionsOnline", () => {
  it("registers the contribution once per financial record", async () => {
    const ctx = setup()

    await ctx.useCase.execute(ctx.params, ctx.member as never, concept())

    expect(ctx.contributions.upsert).toHaveBeenCalledTimes(1)
  })

  it("skips a repeated registration for the same financial record", async () => {
    // The received-payment webhook is retried after a partial failure; the
    // contribution already exists and must not be duplicated.
    const ctx = setup({ contributionId: "contribution-1" })

    await ctx.useCase.execute(ctx.params, ctx.member as never, concept())

    expect(ctx.contributions.upsert).not.toHaveBeenCalled()
  })

  it("keeps manual declarations out of the financial-record dedupe", async () => {
    // A member can declare several contributions; only the bank webhook links
    // one contribution to one income.
    const ctx = setup({ contributionId: "contribution-existing" })
    const { financialRecordId: _financialRecordId, ...manualParams } = ctx.params

    await ctx.useCase.execute(manualParams, ctx.member as never, concept())

    expect(ctx.contributions.one).not.toHaveBeenCalled()
    expect(ctx.contributions.upsert).toHaveBeenCalledTimes(1)
  })
})
