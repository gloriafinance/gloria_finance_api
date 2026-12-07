import { describe, expect, it, jest } from "bun:test"
import { UpdateContributionStatus } from "@/Financial/applications"
import {
  FinancialConcept,
  OnlineContributions,
  OnlineContributionsStatus,
} from "@/Financial/domain"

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

function refundedContribution() {
  return OnlineContributions.fromPrimitives({
    contributionId: "contribution-1",
    member: {
      memberId: "member-1",
      name: "Ana",
      churchId: "church-1",
      churchName: "Church",
    },
    status: OnlineContributionsStatus.REFUNDED,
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

describe("UpdateContributionStatus", () => {
  it("does not reprocess a refunded contribution", async () => {
    const contribution = refundedContribution()
    const contributionRepository = {
      one: jest.fn().mockResolvedValue(contribution),
      upsert: jest.fn(),
    }
    const queueService = { dispatch: jest.fn() }
    const availabilityAccountRepository = {
      one: jest.fn().mockResolvedValue({
        getAvailabilityAccountId: () => "availability-1",
      }),
    }

    const useCase = new UpdateContributionStatus(
      { one: jest.fn() } as never,
      contributionRepository as never,
      queueService as never,
      availabilityAccountRepository as never,
      { one: jest.fn() } as never
    )

    await expect(
      useCase.execute({
        contributionId: "contribution-1",
        status: OnlineContributionsStatus.PROCESSED,
        createdBy: "user-1",
        symbol: "R$",
        availabilityAccountId: "availability-1",
      })
    ).rejects.toMatchObject({
      name: "REFUNDED_CONTRIBUTION_CANNOT_CHANGE_STATUS",
    })

    expect(contribution.getStatus()).toBe(OnlineContributionsStatus.REFUNDED)
    expect(contributionRepository.upsert).not.toHaveBeenCalled()
    expect(queueService.dispatch).not.toHaveBeenCalled()
  })
})
