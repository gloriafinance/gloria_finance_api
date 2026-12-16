import { CancelFinancialRecord } from "@/Financial/applications/financeRecord/CancelFinancialRecord"
import { UpdateFinancialRecord } from "@/Financial/applications/financeRecord/UpdateFinancialRecord"
import {
  FinancialRecordType,
  FinancialRecordSource,
  FinancialRecordStatus,
  FinancialConcept,
  OnlineContributions,
  OnlineContributionsStatus,
  TypeOperationMoney,
  type FinanceRecord,
} from "@/Financial/domain"
import type {
  IAvailabilityAccountRepository,
  IFinancialRecordRepository,
  IOnlineContributionsRepository,
} from "@/Financial/domain/interfaces"
import type { IFinancialYearRepository } from "@/ConsolidatedFinancial/domain"
import { type IQueueService, QueueName } from "@/package/queue/domain"
import { MongoTransaction } from "@abejarano/ts-mongodb-criteria"

describe("CancelFinancialRecord", () => {
  const financialYearRepository = {
    one: jest.fn(),
  } as unknown as jest.Mocked<IFinancialYearRepository>
  const financialRecordRepository = {
    one: jest.fn(),
    upsert: jest.fn(),
  } as unknown as jest.Mocked<IFinancialRecordRepository>
  const availabilityAccountRepository = {
    one: jest.fn(),
  } as unknown as jest.Mocked<IAvailabilityAccountRepository>
  const queueService = {
    dispatch: jest.fn(),
    dispatchConfirmed: jest.fn().mockResolvedValue(undefined),
  } as jest.Mocked<IQueueService>
  const contributionRepository = {
    one: jest.fn(),
    upsert: jest.fn(),
  } as unknown as jest.Mocked<IOnlineContributionsRepository>
  const availabilityAccount = {
    getChurchId: () => "church-1",
    getId: () => "availability-db-id",
    getAvailabilityAccountId: () => "availability-1",
    getType: () => "CASH",
    toPrimitives: () => ({}),
  } as any

  let useCase: CancelFinancialRecord

  beforeEach(() => {
    jest.clearAllMocks()
    financialYearRepository.one.mockResolvedValue({
      isClosed: () => false,
    } as any)
    financialRecordRepository.one.mockResolvedValue({
      getFinancialRecordId: () => "financial-record-1",
      getDate: () => new Date(),
      getChurchId: () => "church-1",
      getType: () => FinancialRecordType.OUTGO,
      // Read by the pre-transaction guard: this fixture is cancellable.
      getStatus: () => FinancialRecordStatus.CLEARED,
    } as unknown as FinanceRecord)
    useCase = new CancelFinancialRecord(
      financialYearRepository,
      financialRecordRepository,
      availabilityAccountRepository,
      queueService,
      contributionRepository
    )
    jest.spyOn(useCase as any, "cancelOutgoRecord").mockResolvedValue({
      financialRecordId: "financial-record-1",
      availabilityAccount,
      amount: 100,
      concept: "Reversão do movimento financial-record-1",
      operationType: TypeOperationMoney.MONEY_IN,
      createdAt: new Date("2026-08-10"),
      purchaseId: "purchase-1",
      costCenterId: "cost-center-1",
      costCenterAvailabilityAccount: {
        availabilityAccountId: "availability-1",
        accountName: "Cash",
        accountType: "CASH",
        symbol: "R$",
      },
    })
  })

  it("does not delete the purchase when the cancellation transaction cannot commit", async () => {
    const commitError = new Error("transaction commit failed")
    const transactionRun = jest
      .spyOn(MongoTransaction, "run")
      .mockImplementation(async (callback) => {
        await callback({} as MongoTransaction)
        throw commitError
      })

    await expect(
      useCase.execute({
        financialRecordId: "financial-record-1",
        churchId: "church-1",
        createdBy: "user-1",
      })
    ).rejects.toThrow(commitError)

    expect(queueService.dispatchConfirmed).not.toHaveBeenCalled()
    transactionRun.mockRestore()
  })

  it("restores balances and deletes the purchase after the cancellation transaction commits", async () => {
    const transactionRun = jest
      .spyOn(MongoTransaction, "run")
      .mockImplementation(async (callback) => callback({} as MongoTransaction))

    await useCase.execute({
      financialRecordId: "financial-record-1",
      churchId: "church-1",
      createdBy: "user-1",
    })

    expect(queueService.dispatchConfirmed).toHaveBeenCalledWith(
      QueueName.UpdateAvailabilityAccountBalanceJob,
      expect.objectContaining({
        amount: 100,
        operationType: TypeOperationMoney.MONEY_IN,
      }),
      expect.anything()
    )
    expect(queueService.dispatchConfirmed).toHaveBeenCalledWith(
      QueueName.UpdateCostCenterMasterJob,
      expect.objectContaining({
        amount: 100,
        costCenterId: "cost-center-1",
        operation: "subtract",
      }),
      expect.anything()
    )
    expect(queueService.dispatchConfirmed).toHaveBeenCalledWith(
      QueueName.PurchasesEvent,
      {
        event: "delete",
        source: "financialRegistrationCancelled",
        data: { purchaseIds: ["purchase-1"] },
      }
    )
    transactionRun.mockRestore()
  })

  it("keeps a manual income cancellation in the record month and out of the contribution flow", async () => {
    const recordDate = new Date("2026-11-10T00:00:00.000Z")
    const incomeRecord = {
      getFinancialRecordId: () => "financial-record-1",
      getChurchId: () => "church-1",
      getDate: () => recordDate,
      getType: () => FinancialRecordType.INCOME,
      getStatus: () => FinancialRecordStatus.CLEARED,
      getReference: () => undefined,
    } as any
    financialRecordRepository.one.mockResolvedValue(incomeRecord)

    const transactionRun = jest
      .spyOn(MongoTransaction, "run")
      .mockImplementation(async (callback) => callback({} as MongoTransaction))
    const cancelRecord = jest.spyOn(useCase as any, "cancelRecord").mockResolvedValue({
      availabilityAccount,
      amount: 100,
      concept: "Reversão do movimento financial-record-1",
      operationType: TypeOperationMoney.MONEY_OUT,
      createdAt: new Date("2026-12-07T00:00:00.000Z"),
    })
    const refundContribution = jest
      .spyOn(useCase as any, "refundContribution")
      .mockResolvedValue(undefined)

    await useCase.execute({
      financialRecordId: "financial-record-1",
      churchId: "church-1",
      createdBy: "user-1",
    })

    // The manual flow still validates the original month, not the cancellation
    // date, and it never reaches the contribution refund.
    expect(financialYearRepository.one).toHaveBeenCalledWith({
      month: 11,
      year: 2026,
      churchId: "church-1",
    })
    expect(cancelRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        financialRecord: incomeRecord,
        origin: { type: "MANUAL" },
      })
    )
    expect(refundContribution).not.toHaveBeenCalled()
    expect(contributionRepository.one).not.toHaveBeenCalled()
    expect(contributionRepository.upsert).not.toHaveBeenCalled()
    expect(queueService.dispatchConfirmed).toHaveBeenCalledWith(
      QueueName.UpdateAvailabilityAccountBalanceJob,
      expect.objectContaining({ amount: 100 }),
      expect.anything()
    )

    transactionRun.mockRestore()
  })

  it("preserves the original financial concept in the reversal", async () => {
    const financialConcept = {
      getFinancialConceptId: () => "concept-1",
      getType: () => "INCOME",
    } as any
    const financeRecordReversal = jest
      .spyOn(useCase as any, "financeRecordReversal")
      .mockResolvedValue(undefined)
    const updateFinancialRecord = jest
      .spyOn(UpdateFinancialRecord.prototype, "execute")
      .mockResolvedValue(undefined)

    availabilityAccountRepository.one = jest
      .fn()
      .mockResolvedValue(availabilityAccount)

    await (useCase as any).cancelRecord({
      financialRecord: {
        getAvailabilityAccountId: () => "availability-1",
        getFinancialConcept: () => financialConcept,
        getChurchId: () => "church-1",
        getAmount: () => 100,
        getFinancialRecordId: () => "financial-record-1",
        getId: () => "financial-db-id",
        toPrimitives: () => ({
          financialConcept: { financialConceptId: "concept-1" },
        }),
      } as any,
      createdBy: "user-1",
      transaction: {} as MongoTransaction,
      origin: { type: "MANUAL" },
      cancellationDate: new Date("2026-12-07T00:00:00.000Z"),
    })

    expect(financeRecordReversal).toHaveBeenCalledWith(
      expect.objectContaining({
        financeRecordReversal: expect.objectContaining({
          financialConcept,
          status: FinancialRecordStatus.VOID,
          source: FinancialRecordSource.MANUAL,
        }),
      })
    )

    updateFinancialRecord.mockRestore()
  })

  describe("banking refund of an income", () => {
    const conceptPrimitives = () => FinancialConceptPrimitives()
    const concept = () => FinancialConcept.fromPrimitives(conceptPrimitives())

    const bankAccount = {
      getChurchId: () => "church-1",
      getAvailabilityAccountId: () => "availability-1",
      getId: () => "availability-db-id",
      getAccountName: () => "Itaú",
      getType: () => "BANK",
      getSource: () => ({ bankId: "bank-1" }),
      getSymbol: () => "R$",
      toPrimitives: () => ({}),
    } as any

    function income(params?: {
      status?: FinancialRecordStatus
      bankingExternalReference?: string
      reference?: { type: string; entityId: string }
    }) {
      return {
        getFinancialRecordId: () => "financial-record-1",
        getId: () => "financial-db-id",
        getChurchId: () => "church-1",
        getType: () => FinancialRecordType.INCOME,
        getStatus: () => params?.status ?? FinancialRecordStatus.RECONCILED,
        getDate: () => new Date("2026-11-10T00:00:00.000Z"),
        getAmount: () => 100,
        getAvailabilityAccountId: () => "availability-1",
        getAvailabilityAccount: () => ({
          availabilityAccountId: "availability-1",
          accountName: "Itaú",
          accountType: "BANK",
          symbol: "R$",
        }),
        getFinancialConcept: () => concept(),
        getCostCenterId: () => undefined,
        getReference: () => params?.reference,
        toPrimitives: () => ({
          financialRecordId: "financial-record-1",
          churchId: "church-1",
          amount: 100,
          type: FinancialRecordType.INCOME,
          status: params?.status ?? FinancialRecordStatus.RECONCILED,
          source: FinancialRecordSource.AUTO,
          createdBy: "system",
          date: "2026-11-10T00:00:00.000Z",
          availabilityAccount: {
            availabilityAccountId: "availability-1",
            accountName: "Itaú",
            accountType: "BANK",
            symbol: "R$",
          },
          financialConcept: conceptPrimitives(),
          bankingExternalReference: params?.bankingExternalReference,
        }),
        voidAfterBankingCancellation(externalReference: string) {
          if (params?.bankingExternalReference !== externalReference) {
            throw Object.assign(new Error("mismatch"), {
              name: "BANKING_TRANSFER_CANCELLATION_MISMATCH",
            })
          }
          this.status = FinancialRecordStatus.VOID
        },
        setStatus(status: FinancialRecordStatus) {
          this.status = status
        },
        update() {},
        status: params?.status ?? FinancialRecordStatus.RECONCILED,
      } as any
    }

    function contribution(status = OnlineContributionsStatus.PROCESSED) {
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
        financialConcept: conceptPrimitives(),
        paidAt: "2026-11-10T00:00:00.000Z",
        financialRecordId: "financial-record-1",
      })
    }

    beforeEach(() => {
      availabilityAccountRepository.one = jest
        .fn()
        .mockResolvedValue(bankAccount)
      jest
        .spyOn(MongoTransaction, "run")
        .mockImplementation(async (callback) =>
          callback({} as MongoTransaction)
        )
    })

    afterEach(() => {
      jest.restoreAllMocks()
    })

    it("reverses the income and refunds the contribution its record settled", async () => {
      const record = income({ bankingExternalReference: "pay_123" })
      financialRecordRepository.one.mockResolvedValue(record)
      contributionRepository.one.mockResolvedValue(contribution())

      await useCase.executeBankingTransferCancellation({
        existing: record,
        externalReference: "pay_123",
        contributionId: "contribution-1",
        churchId: "church-1",
        createdBy: "system",
      })

      const reversal = (financialRecordRepository.upsert as jest.Mock).mock
        .calls[0]![0] as FinanceRecord
      expect(reversal.getType()).toBe(FinancialRecordType.REVERSAL)
      expect(reversal.getAmount()).toBe(-100)
      expect(reversal.getStatus()).toBe(FinancialRecordStatus.VOID)
      expect(reversal.toPrimitives().source).toBe(FinancialRecordSource.AUTO)

      const voided = (financialRecordRepository.upsert as jest.Mock).mock
        .calls[1]![0] as any
      expect(voided.getFinancialRecordId()).toBe("financial-record-1")
      expect(voided.status).toBe(FinancialRecordStatus.VOID)

      expect(queueService.dispatchConfirmed).toHaveBeenCalledWith(
        QueueName.UpdateAvailabilityAccountBalanceJob,
        expect.objectContaining({
          amount: 100,
          operationType: TypeOperationMoney.MONEY_OUT,
        }),
        expect.anything()
      )

      const refunded = (contributionRepository.upsert as jest.Mock).mock
        .calls[0]![0] as OnlineContributions
      expect(refunded.getStatus()).toBe(OnlineContributionsStatus.REFUNDED)
    })

    it("rejects a cancellation that does not match the stored banking reference", async () => {
      const record = income({ bankingExternalReference: "pay_other" })
      financialRecordRepository.one.mockResolvedValue(record)

      await expect(
        useCase.executeBankingTransferCancellation({
          existing: record,
          externalReference: "pay_123",
          contributionId: "contribution-1",
          churchId: "church-1",
          createdBy: "system",
        })
      ).rejects.toMatchObject({
        name: "BANKING_TRANSFER_CANCELLATION_MISMATCH",
      })

      expect(financialRecordRepository.upsert).toHaveBeenCalledTimes(1)
      expect(
        (
          financialRecordRepository.upsert as jest.Mock
        ).mock.calls[0]![0].getType()
      ).toBe(FinancialRecordType.REVERSAL)
      expect(contributionRepository.upsert).not.toHaveBeenCalled()
      expect(queueService.dispatchConfirmed).not.toHaveBeenCalled()
    })

    it("does not reverse an already voided income but still refunds the contribution", async () => {
      const record = income({
        status: FinancialRecordStatus.VOID,
        bankingExternalReference: "pay_123",
      })
      financialRecordRepository.one.mockResolvedValue(record)
      contributionRepository.one.mockResolvedValue(contribution())

      await useCase.executeBankingTransferCancellation({
        existing: record,
        externalReference: "pay_123",
        contributionId: "contribution-1",
        churchId: "church-1",
        createdBy: "system",
      })

      expect(financialRecordRepository.upsert).not.toHaveBeenCalled()
      expect(queueService.dispatchConfirmed).not.toHaveBeenCalled()

      const refunded = (contributionRepository.upsert as jest.Mock).mock
        .calls[0]![0] as OnlineContributions
      expect(refunded.getStatus()).toBe(OnlineContributionsStatus.REFUNDED)
    })

    it("refunds a cleared income that the provider confirms was returned", async () => {
      const record = income({
        status: FinancialRecordStatus.CLEARED,
        bankingExternalReference: "pay_123",
      })
      financialRecordRepository.one.mockResolvedValue(record)

      await useCase.executeBankingTransferCancellation({
        existing: record,
        externalReference: "pay_123",
        churchId: "church-1",
        createdBy: "system",
      })

      const reversal = (financialRecordRepository.upsert as jest.Mock).mock
        .calls[0]![0] as FinanceRecord
      expect(reversal.getType()).toBe(FinancialRecordType.REVERSAL)
      expect(contributionRepository.one).not.toHaveBeenCalled()
    })

    it("blocks the refund of an income settled by an account receivable installment", async () => {
      const record = income({
        bankingExternalReference: "pay_123",
        reference: { type: "AccountReceivable", entityId: "account-1" },
      })
      financialRecordRepository.one.mockResolvedValue(record)

      await expect(
        useCase.executeBankingTransferCancellation({
          existing: record,
          externalReference: "pay_123",
          churchId: "church-1",
          createdBy: "system",
        })
      ).rejects.toMatchObject({
        name: "INCOME_REFUND_REQUIRES_ACCOUNT_RECEIVABLE_REVERSAL",
      })

      expect(financialRecordRepository.upsert).not.toHaveBeenCalled()
      expect(queueService.dispatchConfirmed).not.toHaveBeenCalled()
    })
  })
})

function FinancialConceptPrimitives() {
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
