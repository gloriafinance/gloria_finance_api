import { describe, expect, it } from "bun:test"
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

describe("OnlineContributions refund", () => {
  it("moves a processed contribution to refunded", () => {
    const item = contribution(OnlineContributionsStatus.PROCESSED)

    item.refund()

    expect(item.getStatus()).toBe(OnlineContributionsStatus.REFUNDED)
  })

  it("is idempotent when the provider repeats the refund", () => {
    const item = contribution(OnlineContributionsStatus.REFUNDED)

    item.refund()

    expect(item.getStatus()).toBe(OnlineContributionsStatus.REFUNDED)
  })

  it.each([
    OnlineContributionsStatus.PENDING_VERIFICATION,
    OnlineContributionsStatus.REJECTED,
  ])("refuses to refund a contribution in %s", (status) => {
    const item = contribution(status)

    expect(() => item.refund()).toThrow(
      expect.objectContaining({ name: "CONTRIBUTION_CANNOT_BE_REFUNDED" })
    )
  })

  it("refuses to mark a contribution as refunded without the bank confirmation", () => {
    const item = contribution(OnlineContributionsStatus.PROCESSED)

    expect(() =>
      item.updateStatus(OnlineContributionsStatus.REFUNDED)
    ).toThrow(
      expect.objectContaining({
        name: "CONTRIBUTION_REFUND_REQUIRES_BANK_CONFIRMATION",
      })
    )
    expect(item.getStatus()).toBe(OnlineContributionsStatus.PROCESSED)
  })

  it("refuses to leave the refunded state", () => {
    const item = contribution(OnlineContributionsStatus.REFUNDED)

    expect(() =>
      item.updateStatus(OnlineContributionsStatus.PROCESSED)
    ).toThrow(
      expect.objectContaining({
        name: "REFUNDED_CONTRIBUTION_CANNOT_CHANGE_STATUS",
      })
    )
    expect(item.getStatus()).toBe(OnlineContributionsStatus.REFUNDED)
  })

  it("accepts the refunded state again", () => {
    const item = contribution(OnlineContributionsStatus.REFUNDED)

    item.updateStatus(OnlineContributionsStatus.REFUNDED)

    expect(item.getStatus()).toBe(OnlineContributionsStatus.REFUNDED)
  })
})
