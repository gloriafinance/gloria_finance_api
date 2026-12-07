import { afterEach, describe, expect, it, jest, mock } from "bun:test"
import path from "node:path"

const PROJECT_ROOT = path.resolve(import.meta.dir, "../..")

// The service imports SocketIOService from the bootstrap barrel, which also
// loads the HTTP application, and the HTML adapters in the graph read APP_DIR
// from the application entry point. The refund path never touches either, so
// both are replaced before importing anything that reaches them.
mock.module(path.join(PROJECT_ROOT, "src/app.ts"), () => ({
  APP_DIR: PROJECT_ROOT,
}))
mock.module(path.join(PROJECT_ROOT, "src/bootstrap/index.ts"), () => ({
  SocketIOService: {
    getInstance: () => ({ notifyClient: () => {} }),
  },
}))

const { ProcessAsaasTransactionService } =
  await import("@/Webhook/infrastructure/services/ProcessAsaasTransaction.service")
const { CancelFinancialRecord } = await import("@/Financial/applications")
const { FinancialRecordType } = await import("@/Financial/domain")
const { FinancialYearMongoRepository } =
  await import("@/ConsolidatedFinancial/infrastructure")
const { AvailabilityAccountMongoRepository } =
  await import("@/FinanceConfig/infrastructure/presistence")
const { FinanceRecordMongoRepository, OnlineContributionsMongoRepository } =
  await import("@/Financial/infrastructure")
const { QueueService } = await import("@/package/queue/infrastructure")

afterEach(() => {
  jest.restoreAllMocks()
})

function setup(params: { record?: any; contribution?: any } = {}) {
  const financeRecords = {
    one: jest.fn().mockResolvedValue(params.record),
  }
  const contributions = {
    one: jest.fn().mockResolvedValue(params.contribution),
  }

  // The refund path resolves these collaborators through their singletons.
  jest
    .spyOn(FinancialYearMongoRepository, "getInstance")
    .mockReturnValue({} as never)
  jest
    .spyOn(AvailabilityAccountMongoRepository, "getInstance")
    .mockReturnValue({} as never)
  jest
    .spyOn(FinanceRecordMongoRepository, "getInstance")
    .mockReturnValue(financeRecords as never)
  jest
    .spyOn(OnlineContributionsMongoRepository, "getInstance")
    .mockReturnValue(contributions as never)
  jest.spyOn(QueueService, "getInstance").mockReturnValue({} as never)

  const cancellation = jest
    .spyOn(
      CancelFinancialRecord.prototype,
      "executeBankingTransferCancellation"
    )
    .mockResolvedValue(undefined)

  const service = new ProcessAsaasTransactionService(
    {} as never,
    {} as never,
    financeRecords as never,
    {} as never
  )

  return { service, financeRecords, contributions, cancellation }
}

function income(overrides?: { amount?: number; churchId?: string }) {
  return {
    getFinancialRecordId: () => "financial-record-1",
    getChurchId: () => overrides?.churchId ?? "church-1",
    getType: () => FinancialRecordType.INCOME,
    getAmount: () => overrides?.amount ?? 100,
  }
}

describe("ProcessAsaasTransactionService refund", () => {
  it("reverses the income that owns the refunded provider payment", async () => {
    const record = income()
    const contribution = { getContributionId: () => "contribution-1" }
    const ctx = setup({ record, contribution })

    await ctx.service.refund({
      churchId: "church-1",
      amount: 100,
      providerPaymentId: "pay_123",
    })

    expect(ctx.financeRecords.one).toHaveBeenCalledWith({
      bankingExternalReference: "pay_123",
      churchId: "church-1",
    })
    // The contribution is resolved through the income it settled: that link is
    // what makes the refund of both rows atomic.
    expect(ctx.contributions.one).toHaveBeenCalledWith({
      financialRecordId: "financial-record-1",
    })
    expect(ctx.cancellation).toHaveBeenCalledWith({
      existing: record,
      externalReference: "pay_123",
      contributionId: "contribution-1",
      churchId: "church-1",
      createdBy: "system",
    })
  })

  it("raises FINANCIAL_MOVEMENT_NOT_FOUND when no income carries the provider payment", async () => {
    const ctx = setup()

    await expect(
      ctx.service.refund({
        churchId: "church-1",
        amount: 100,
        providerPaymentId: "pay_123",
      })
    ).rejects.toMatchObject({ name: "FINANCIAL_MOVEMENT_NOT_FOUND" })

    expect(ctx.cancellation).not.toHaveBeenCalled()
  })

  it("refuses a refund that resolves to an outgo record", async () => {
    const record = { ...income(), getType: () => FinancialRecordType.OUTGO }
    const ctx = setup({ record })

    await expect(
      ctx.service.refund({
        churchId: "church-1",
        amount: 100,
        providerPaymentId: "pay_123",
      })
    ).rejects.toMatchObject({
      name: "BANKING_TRANSFER_CANCELLATION_MISMATCH",
    })

    expect(ctx.cancellation).not.toHaveBeenCalled()
  })

  it("refuses a partial refund", async () => {
    const ctx = setup({ record: income({ amount: 100 }) })

    await expect(
      ctx.service.refund({
        churchId: "church-1",
        amount: 40,
        providerPaymentId: "pay_123",
      })
    ).rejects.toMatchObject({ name: "BANKING_REFUND_AMOUNT_MISMATCH" })

    expect(ctx.cancellation).not.toHaveBeenCalled()
  })
})
