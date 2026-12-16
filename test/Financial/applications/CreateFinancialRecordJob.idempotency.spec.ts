import { CreateFinancialRecordJob } from "@/Financial/applications/jobs/CreateFinancialRecord.job"
import {
  AccountType,
  FinancialRecordSource,
  FinancialRecordStatus,
  FinancialRecordType,
} from "@/Financial/domain"
import type { IFinancialRecordRepository } from "@/Financial/domain/interfaces"
import type { IFinancialYearRepository } from "@/ConsolidatedFinancial/domain"
import type { IQueueService } from "@/package/queue/domain"
import type { IStorageService } from "@/Shared/domain"

const args = () => ({
  financialRecordId: "urn:financialRecord:purchase:1",
  operationId: "purchase:1",
  operationFingerprint: "fingerprint-1",
  churchId: "church-1",
  amount: 500,
  description: "Office supplies",
  date: new Date("2026-12-10T00:00:00.000Z"),
  financialRecordType: FinancialRecordType.OUTGO,
  source: FinancialRecordSource.AUTO,
  status: FinancialRecordStatus.CLEARED,
  financialConcept: {
    financialConceptId: "concept-1",
    name: "Office expense",
    description: "Office expense",
    active: true,
    type: FinancialRecordType.OUTGO,
    statementCategory: "OPERATING_EXPENSES",
    churchId: "church-1",
    affectsCashFlow: true,
    affectsResult: true,
    affectsBalance: false,
    isOperational: true,
  } as any,
  costCenter: {
    costCenterId: "cost-center-1",
    name: "Operations",
    churchId: "church-1",
  } as any,
  availabilityAccount: {
    aggregateId: "account-db-id",
    availabilityAccountId: "account-1",
    accountName: "Bank",
    accountType: AccountType.BANK,
    active: true,
    balance: 1000,
    churchId: "church-1",
    symbol: "R$",
    source: { bankId: "bank-1" },
  } as any,
  createdBy: "member-1",
  voucher: "voucher-1.pdf",
})

describe("CreateFinancialRecordJob idempotency", () => {
  const records = new Map<string, any>()
  const jobs = new Map<string, unknown>()
  const financialRecordRepository = {
    one: jest.fn(async ({ financialRecordId }) =>
      records.get(financialRecordId)
    ),
    persistIdempotently: jest.fn(async (record) => {
      const id = record.getFinancialRecordId()
      const existing = records.get(id)
      if (!existing) records.set(id, record)
      return existing ?? record
    }),
  } as unknown as jest.Mocked<IFinancialRecordRepository>
  const financialYearRepository = {
    one: jest.fn().mockResolvedValue({ isClosed: () => false }),
  } as unknown as jest.Mocked<IFinancialYearRepository>
  const store = {
    deleteFile: jest.fn().mockResolvedValue(undefined),
  } as unknown as jest.Mocked<IStorageService>
  const queueService = {
    dispatch: jest.fn(async (_name, data, options) => {
      if (options?.jobId) jobs.set(options.jobId, data)
    }),
    dispatchConfirmed: jest.fn(async (_name, data, options) => {
      if (options?.jobId) jobs.set(options.jobId, data)
    }),
  } as unknown as jest.Mocked<IQueueService>

  beforeEach(() => {
    records.clear()
    jobs.clear()
    jest.clearAllMocks()
  })

  it("re-executes completed financial work without creating another record or job", async () => {
    const job = new CreateFinancialRecordJob(
      financialYearRepository,
      financialRecordRepository,
      store,
      queueService
    )

    await job.handle(args())
    await job.handle(args())

    expect(records.size).toBe(1)
    expect(queueService.dispatchConfirmed).toHaveBeenCalledTimes(6)
    expect(financialRecordRepository.persistIdempotently).toHaveBeenCalledTimes(
      2
    )
  })

  it("does not delete a voucher after the financial record is persisted", async () => {
    let failCostCenter = true
    queueService.dispatchConfirmed.mockImplementation(
      async (name, data, options) => {
        if (name === "UpdateCostCenterMasterJob" && failCostCenter) {
          failCostCenter = false
          throw new Error("cost center queue unavailable")
        }
        if (options?.jobId) jobs.set(options.jobId, data)
      }
    )
    const job = new CreateFinancialRecordJob(
      financialYearRepository,
      financialRecordRepository,
      store,
      queueService
    )

    await expect(job.handle(args())).rejects.toThrow(
      "cost center queue unavailable"
    )
    await expect(job.handle(args())).resolves.toBeUndefined()

    expect(records.size).toBe(1)
    expect(store.deleteFile).not.toHaveBeenCalled()
  })

  it("does not delete a voucher owned by a persisted purchase when record persistence fails", async () => {
    const failedRepository = {
      one: jest.fn().mockResolvedValue(undefined),
      persistIdempotently: jest
        .fn()
        .mockRejectedValue(new Error("financial database unavailable")),
    } as unknown as IFinancialRecordRepository
    const job = new CreateFinancialRecordJob(
      financialYearRepository,
      failedRepository,
      store,
      queueService
    )

    await expect(
      job.handle({ ...args(), purchasePersisted: true })
    ).rejects.toThrow("financial database unavailable")

    expect(store.deleteFile).not.toHaveBeenCalled()
  })

  it("recovers a persisted purchase after its accounting period is closed", async () => {
    const job = new CreateFinancialRecordJob(
      financialYearRepository,
      financialRecordRepository,
      store,
      queueService
    )

    await job.handle(args())
    financialYearRepository.one.mockResolvedValue({ isClosed: () => true })

    await expect(job.handle(args())).resolves.toBeUndefined()

    expect(records.size).toBe(1)
    financialYearRepository.one.mockResolvedValue({ isClosed: () => false })
  })

  it("uses the persisted financial data when recovering effects", async () => {
    const job = new CreateFinancialRecordJob(
      financialYearRepository,
      financialRecordRepository,
      store,
      queueService
    )

    await job.handle(args())
    const callsBeforeRetry = queueService.dispatchConfirmed.mock.calls.length

    await job.handle({ ...args(), amount: 900 })

    const effectCalls =
      queueService.dispatchConfirmed.mock.calls.slice(callsBeforeRetry)
    expect(
      effectCalls.find(
        (call) => call[0] === "UpdateAvailabilityAccountBalanceJob"
      )?.[1]?.amount
    ).toBe(500)
    expect(
      effectCalls.find((call) => call[0] === "UpdateCostCenterMasterJob")?.[1]
        ?.amount
    ).toBe(500)
  })

  it("does not reactivate a purchase financial record that is already void", async () => {
    const job = new CreateFinancialRecordJob(
      financialYearRepository,
      financialRecordRepository,
      store,
      queueService
    )

    await job.handle(args())
    records.get(args().financialRecordId).setStatus(FinancialRecordStatus.VOID)
    const callsBeforeRetry = queueService.dispatchConfirmed.mock.calls.length

    await job.handle(args())

    expect(queueService.dispatchConfirmed.mock.calls.length).toBe(
      callsBeforeRetry
    )
  })
})
