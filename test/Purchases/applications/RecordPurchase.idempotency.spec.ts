import { RecordPurchase } from "@/Purchases/applications/RecordPurchase"
import { Job, type MinimalQueue } from "bullmq"
import { AccountType, AvailabilityAccount } from "@/FinanceConfig/domain"
import {
  buildPurchaseOperation,
  PurchaseOperationConflict,
  type IPurchaseRepository,
} from "@/Purchases/domain"
import { FinancialRecordStatus } from "@/Financial/domain"
import type { IFinancialRecordRepository } from "@/Financial/domain/interfaces"
import type {
  IAvailabilityAccountRepository,
  IFinancialConceptRepository,
  IFinancialConfigurationRepository,
} from "@/FinanceConfig/domain"
import type { IQueueService } from "@/package/queue/domain"

class BullMqJobValidationProbe extends Job {
  validateJobOptions(): void {
    this.validateOptions(this.asJSON())
  }
}

const bullMqQueue = {
  name: "purchase-test",
  qualifiedName: "bull:purchase-test",
  opts: {},
  toKey: (type: string) => `bull:purchase-test:${type}`,
  backend: undefined,
} as unknown as MinimalQueue

const request = (overrides: Record<string, unknown> = {}) => ({
  sessionId: "session-1",
  churchId: "church-1",
  costCenterId: "cost-center-1",
  financialConceptId: "concept-1",
  purchaseDate: new Date("2026-12-10T00:00:00.000Z"),
  total: 500,
  tax: 0,
  description: "Office supplies",
  invoice: "invoice-1.pdf",
  items: [{ quantity: 1, price: 500, name: "Paper" }],
  availabilityAccountId: "account-1",
  createdBy: "member-1",
  ...overrides,
})

describe("RecordPurchase idempotency", () => {
  const stored = new Map<string, any>()
  const jobs = new Map<string, unknown>()
  const account = AvailabilityAccount.create(
    "church-1",
    "Cash",
    true,
    AccountType.BANK,
    "R$",
    { bankId: "bank-1" }
  )
  const costCenter = {
    getCostCenterId: () => "cost-center-1",
    getCostCenterName: () => "Operations",
    toPrimitives: () => ({
      costCenterId: "cost-center-1",
      name: "Operations",
      churchId: "church-1",
    }),
  }
  const concept = {
    getName: () => "Office expense",
    getType: () => "OUTGO",
  }
  const purchaseRepository = {
    upsert: jest.fn(async (purchase) => {
      stored.set(purchase.getPurchaseId(), purchase)
    }),
    persistIdempotently: jest.fn(async (purchase) => {
      const operationId = purchase.getOperationId()!
      const existing = stored.get(operationId)
      if (
        existing &&
        existing.getOperationFingerprint() !==
          purchase.getOperationFingerprint()
      ) {
        throw new PurchaseOperationConflict(operationId)
      }
      if (!existing) stored.set(operationId, purchase)
      return existing ?? purchase
    }),
  } as unknown as jest.Mocked<IPurchaseRepository>
  const availabilityAccountRepository = {
    one: jest.fn().mockResolvedValue(account),
  } as unknown as jest.Mocked<IAvailabilityAccountRepository>
  const financialConfigurationRepository = {
    findCostCenterByCostCenterId: jest.fn().mockResolvedValue(costCenter),
  } as unknown as jest.Mocked<IFinancialConfigurationRepository>
  const financialConceptRepository = {
    one: jest.fn().mockResolvedValue(concept),
  } as unknown as jest.Mocked<IFinancialConceptRepository>
  const queueService = {
    dispatch: jest.fn(async (_name, data, options) => {
      if (options?.jobId) jobs.set(options.jobId, data)
    }),
    dispatchConfirmed: jest.fn(async (_name, data, options) => {
      if (options?.jobId) jobs.set(options.jobId, data)
    }),
  } as unknown as jest.Mocked<IQueueService>
  const storage = {
    deleteFile: jest.fn().mockResolvedValue(undefined),
  }
  const financialRecordRepository = {
    one: jest.fn().mockResolvedValue(null),
  } as unknown as jest.Mocked<IFinancialRecordRepository>

  beforeEach(() => {
    stored.clear()
    jobs.clear()
    jest.clearAllMocks()
    financialRecordRepository.one.mockResolvedValue(null)
  })

  const execute = (input = request()) =>
    new RecordPurchase(
      purchaseRepository,
      availabilityAccountRepository,
      financialConfigurationRepository,
      financialConceptRepository,
      queueService,
      storage as any,
      financialRecordRepository
    ).execute(input)

  it("keeps one purchase and one financial job for concurrent retries", async () => {
    await Promise.all([execute(), execute()])

    expect(stored.size).toBe(1)
    expect(jobs.size).toBe(1)
    expect(purchaseRepository.persistIdempotently).toHaveBeenCalledTimes(2)
  })

  it("uses a BullMQ-compatible job ID", async () => {
    await execute()

    const [jobId] = [...jobs.keys()]
    const job = new BullMqJobValidationProbe(
      bullMqQueue,
      "CreateFinancialRecordJob",
      {},
      { jobId }
    )

    expect(() => job.validateJobOptions()).not.toThrow()
    expect(jobId).not.toContain(":")
  })

  it("does not conflict when a retry receives a new uploaded invoice path", async () => {
    await execute()

    await expect(
      execute(request({ invoice: "new-upload-generated-by-retry.pdf" }))
    ).resolves.toBeUndefined()

    expect(stored.size).toBe(1)
  })

  it("rejects reusing an identity with incompatible financial data", async () => {
    await execute()

    await expect(execute(request({ total: 700 }))).rejects.toBeInstanceOf(
      PurchaseOperationConflict
    )
    expect(stored.size).toBe(1)
    expect(jobs.size).toBe(1)
  })

  it("allows identical purchases with distinct identities or churches", async () => {
    await execute()
    await execute(request({ sessionId: "session-2" }))
    await execute(request({ churchId: "church-2", sessionId: "session-1" }))

    expect(stored.size).toBe(3)
    expect(jobs.size).toBe(3)
  })

  it("protects the voucher of a persisted manual purchase", async () => {
    await execute(request({ sessionId: undefined }))

    const [, financialRecord] = queueService.dispatch.mock.calls[0]!
    expect(financialRecord.purchasePersisted).toBe(true)
    expect(financialRecord.financialRecordId).toContain("urn:financialRecord:")
  })

  it("deletes a replacement voucher while preserving the persisted voucher", async () => {
    await execute()

    await execute(request({ invoice: "new-upload.pdf" }))

    expect(storage.deleteFile).toHaveBeenCalledWith("new-upload.pdf")
    expect([...stored.values()][0].getInvoiceFile()).toBe("invoice-1.pdf")
  })

  it("does not recreate a purchase whose financial record was voided", async () => {
    const input = request({ sessionId: "cancelled-session" })
    const operation = buildPurchaseOperation(input)!
    financialRecordRepository.one.mockResolvedValue({
      getOperationId: () => operation.operationId,
      getOperationFingerprint: () => operation.fingerprint,
      getStatus: () => FinancialRecordStatus.VOID,
    } as any)

    await expect(execute(input)).resolves.toBeUndefined()

    expect(stored.size).toBe(0)
    expect(storage.deleteFile).toHaveBeenCalledWith("invoice-1.pdf")
    expect(queueService.dispatch).not.toHaveBeenCalled()
    expect(queueService.dispatchConfirmed).not.toHaveBeenCalled()
  })
})
