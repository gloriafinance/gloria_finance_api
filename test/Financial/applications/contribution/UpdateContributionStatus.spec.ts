import { afterEach, describe, expect, it, jest } from "bun:test"
import { UpdateContributionStatus } from "@/Financial/applications"
import {
  FinancialConcept,
  FinancialRecordSource,
  FinancialRecordStatus,
  FinancialRecordType,
  OnlineContributions,
  OnlineContributionsStatus,
} from "@/Financial/domain"
import { MongoTransaction } from "@abejarano/ts-mongodb-criteria"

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

function contribution(status: OnlineContributionsStatus) {
  return OnlineContributions.fromPrimitives({
    contributionId: "contribution-1",
    member: {
      memberId: "member-1",
      name: "Ana",
      churchId: "church-1",
      churchName: "Church",
    },
    status,
    amount: 100,
    createdAt: "2026-11-10T00:00:00.000Z",
    bankTransferReceipt: "voucher-1",
    churchId: "church-1",
    observation: "",
    financialConcept: concept().toPrimitives(),
    paidAt: "2026-11-10T00:00:00.000Z",
    financialRecordId: "financial-record-1",
  })
}

function setup(status: OnlineContributionsStatus) {
  const item = contribution(status)
  const contributionRepository = {
    one: jest.fn().mockResolvedValue(item),
    upsert: jest.fn(),
  }
  const createFinancialRecord = { execute: jest.fn() }
  const availabilityAccountRepository = {
    one: jest.fn().mockResolvedValue({
      getAvailabilityAccountId: () => "availability-1",
    }),
  }
  jest
    .spyOn(MongoTransaction, "run")
    .mockImplementation(async (callback) => callback({} as MongoTransaction))

  const useCase = new UpdateContributionStatus(
    { one: jest.fn() } as never,
    contributionRepository as never,
    createFinancialRecord as never,
    availabilityAccountRepository as never,
    { one: jest.fn() } as never,
    { one: jest.fn() } as never
  )

  return {
    useCase,
    item,
    contributionRepository,
    createFinancialRecord,
  }
}

describe("UpdateContributionStatus", () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it("still processes a declared contribution", async () => {
    const ctx = setup(OnlineContributionsStatus.PENDING_VERIFICATION)

    await ctx.useCase.execute({
      contributionId: "contribution-1",
      status: OnlineContributionsStatus.PROCESSED,
      createdBy: "user-1",
      symbol: "R$",
      availabilityAccountId: "availability-1",
    })

    expect(ctx.item.getStatus()).toBe(OnlineContributionsStatus.PROCESSED)
    expect(ctx.contributionRepository.upsert).toHaveBeenCalledTimes(1)
    expect(ctx.createFinancialRecord.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 100,
        churchId: "church-1",
        financialRecordType: FinancialRecordType.INCOME,
        source: FinancialRecordSource.AUTO,
        status: FinancialRecordStatus.CLEARED,
        createdBy: "user-1",
      }),
      expect.anything()
    )
  })

  it("still rejects a contribution without booking an income", async () => {
    const ctx = setup(OnlineContributionsStatus.PENDING_VERIFICATION)

    await ctx.useCase.execute({
      contributionId: "contribution-1",
      status: OnlineContributionsStatus.REJECTED,
      createdBy: "user-1",
      symbol: "R$",
      availabilityAccountId: "availability-1",
    })

    expect(ctx.item.getStatus()).toBe(OnlineContributionsStatus.REJECTED)
    expect(ctx.contributionRepository.upsert).toHaveBeenCalledTimes(1)
    expect(ctx.createFinancialRecord.execute).not.toHaveBeenCalled()
  })

  it("does not reprocess a refunded contribution", async () => {
    const ctx = setup(OnlineContributionsStatus.REFUNDED)

    await expect(
      ctx.useCase.execute({
        contributionId: "contribution-1",
        status: OnlineContributionsStatus.PROCESSED,
        createdBy: "user-1",
        symbol: "R$",
        availabilityAccountId: "availability-1",
      })
    ).rejects.toMatchObject({
      name: "REFUNDED_CONTRIBUTION_CANNOT_CHANGE_STATUS",
    })

    expect(ctx.item.getStatus()).toBe(OnlineContributionsStatus.REFUNDED)
    expect(ctx.contributionRepository.upsert).not.toHaveBeenCalled()
    expect(ctx.createFinancialRecord.execute).not.toHaveBeenCalled()
  })
})
