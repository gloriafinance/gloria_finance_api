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
const {
  CancelFinancialRecord,
  CreateFinancialRecord,
  RegisterContributionsOnline,
} = await import("@/Financial/applications")
const { FinancialConcept, FinancialRecordType } =
  await import("@/Financial/domain")
const { MemberMongoRepository } = await import("@/Church/infrastructure")
const { StorageProviderService } = await import("@/Shared/infrastructure")
const { FinancialYearMongoRepository } =
  await import("@/ConsolidatedFinancial/infrastructure")
const { AvailabilityAccountMongoRepository } =
  await import("@/FinanceConfig/infrastructure/presistence")
const { FinanceRecordMongoRepository, OnlineContributionsMongoRepository } =
  await import("@/Financial/infrastructure")
const { QueueService } = await import("@/package/queue/infrastructure")
const { AccountsReceivableMongoRepository } =
  await import("@/AccountsReceivable/infrastructure/persistence/AccountsReceivableMongoRepository")
const { PayAccountReceivable } =
  await import("@/AccountsReceivable/applications/PayAccountReceivable")
const { MongoTransaction } = await import("@abejarano/ts-mongodb-criteria")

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

function conceptPrimitives() {
  return {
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
  }
}

const receivedOperation = {
  id: "evt-1:binding-1:payment",
  bankId: "bank-1",
  churchId: "church-1",
  amount: 100,
  transactionFeeInCents: 0,
  platformFeeInCents: 0,
  date: "2026-11-10T12:00:00.000Z",
  invoice: null,
  externalReference: "concept-1",
  providerPaymentId: "pay_123",
  status: "RECEIVED" as const,
  payer: { name: "Ana", cpfCnpj: "12345678901" },
}

async function flushUntil(predicate: () => boolean) {
  for (let attempt = 0; attempt < 200 && !predicate(); attempt++) {
    await Promise.resolve()
  }
}

describe("ProcessAsaasTransactionService received", () => {
  function setupReceived() {
    const concept = FinancialConcept.fromPrimitives(conceptPrimitives())
    const member = { getMemberId: () => "member-1" }
    const availabilityAccounts = {
      one: jest
        .fn()
        .mockResolvedValue({
          getAvailabilityAccountId: () => "availability-1",
        }),
    }
    const concepts = { one: jest.fn().mockResolvedValue(concept) }
    const financeRecords = { one: jest.fn().mockResolvedValue(undefined) }
    const churches = {
      one: jest.fn().mockResolvedValue({
        getSymbolFormatMoney: () => "R$",
      }),
    }

    jest
      .spyOn(MemberMongoRepository, "getInstance")
      .mockReturnValue({ one: jest.fn().mockResolvedValue(member) } as never)
    jest
      .spyOn(StorageProviderService, "getInstance")
      .mockReturnValue({} as never)
    jest
      .spyOn(FinancialYearMongoRepository, "getInstance")
      .mockReturnValue({} as never)
    jest
      .spyOn(OnlineContributionsMongoRepository, "getInstance")
      .mockReturnValue({} as never)
    jest.spyOn(QueueService, "getInstance").mockReturnValue({} as never)

    jest
      .spyOn(MongoTransaction, "run")
      .mockImplementation(async (callback) => callback({} as MongoTransaction))
    const register = jest
      .spyOn(RegisterContributionsOnline.prototype, "execute")
      .mockResolvedValue(undefined)
    const dispatch = jest
      .spyOn(CreateFinancialRecord.prototype, "execute")
      .mockResolvedValue(undefined)

    const service = new ProcessAsaasTransactionService(
      availabilityAccounts as never,
      concepts as never,
      financeRecords as never,
      churches as never
    )

    return { service, register, dispatch, concept, member }
  }

  it("persists the contribution before booking the income", async () => {
    const ctx = setupReceived()
    let releaseContribution: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      releaseContribution = resolve
    })
    ctx.register.mockImplementation(async () => {
      await gate
    })

    const handling = ctx.service.handle(receivedOperation)
    await flushUntil(() => ctx.register.mock.calls.length > 0)

    expect(ctx.register).toHaveBeenCalledTimes(1)
    expect(ctx.dispatch).not.toHaveBeenCalled()

    releaseContribution()
    await handling

    expect(ctx.dispatch).toHaveBeenCalledTimes(1)
    const [registration] = ctx.register.mock.calls[0]!
    const [record] = ctx.dispatch.mock.calls[0]!
    expect(registration).toMatchObject({
      status: "PROCESSED",
      financialRecordId: record.financialRecordId,
    })
    expect(ctx.dispatch.mock.calls[0]![1]).toEqual(expect.anything())
  })

  it("does not book the income when the contribution cannot be persisted", async () => {
    const ctx = setupReceived()
    ctx.register.mockRejectedValue(new Error("storage down"))

    await expect(ctx.service.handle(receivedOperation)).rejects.toThrow(
      "storage down"
    )

    expect(ctx.dispatch).not.toHaveBeenCalled()
  })

  it("does not duplicate contribution history when an installment payment was already processed", async () => {
    const ctx = setupReceived()
    const account = {
      getAccountReceivableId: () => "receivable-1",
      getAmountPending: () => 100,
      getInstallments: () => [
        {
          installmentId: "inst-1",
          status: "PENDING",
          amount: 100,
          amountPending: 100,
        },
      ],
      getInstallment: (installmentId: string) => ({ installmentId }),
      getFinancialConcept: () => ctx.concept,
    }
    jest
      .spyOn(AccountsReceivableMongoRepository, "getInstance")
      .mockReturnValue({
        one: jest.fn().mockResolvedValue(account),
      } as never)
    const payReceivable = jest
      .spyOn(PayAccountReceivable.prototype, "execute")
      .mockResolvedValue(false)

    await ctx.service.handle({
      ...receivedOperation,
      id: "evt-installment-1",
      externalReference: "urn:installment:inst-1",
    })

    expect(payReceivable).toHaveBeenCalledTimes(1)
    expect(ctx.register).not.toHaveBeenCalled()
  })
})
