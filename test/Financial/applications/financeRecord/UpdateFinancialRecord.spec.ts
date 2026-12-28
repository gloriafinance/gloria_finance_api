import { afterEach, describe, expect, it, jest } from "bun:test"
import { UpdateFinancialRecord } from "@/Financial/applications/financeRecord/UpdateFinancialRecord"
import { FinanceRecord } from "@/Financial/domain"
import { FinancialRecordStatus } from "@/Financial/domain/enums/FinancialRecordType.enum"
import { MongoTransaction } from "@abejarano/ts-mongodb-criteria"

/**
 * A stored record in the given status, expressed as the queue payload the use
 * case receives. Only the fields `fromPrimitives` actually reads are supplied.
 */
function storedRecord(status: FinancialRecordStatus) {
  const now = new Date("2026-10-15T12:00:00.000Z")
  return {
    financialRecordId: "financial-record-1",
    financialConcept: {},
    churchId: "church-1",
    amount: 742.83,
    date: now,
    type: "OUTGO",
    availabilityAccount: { availabilityAccountId: "account-1" },
    description: "Alquiler",
    createdAt: now,
    updatedAt: now,
    source: "AUTO",
    createdBy: "user-1",
    status,
  }
}

function build(status?: FinancialRecordStatus) {
  const financialRecords = {
    one: jest
      .fn()
      .mockResolvedValue(
        status ? FinanceRecord.fromPrimitives(storedRecord(status)) : null
      ),
    upsert: jest.fn(),
  }
  const months = { one: jest.fn().mockResolvedValue({ isClosed: () => false }) }
  const effects = { applyRealization: jest.fn() }
  const service = new UpdateFinancialRecord(
    months as never,
    financialRecords as never,
    { one: jest.fn() } as never,
    effects as never
  )
  return { service, financialRecords, effects }
}

afterEach(() => {
  jest.restoreAllMocks()
})

describe("UpdateFinancialRecord", () => {
  it("refuses to void a reconciled record", async () => {
    const transactionRun = jest
      .spyOn(MongoTransaction, "run")
      .mockImplementation(async (callback) => callback({} as MongoTransaction))
    const { service, financialRecords } = build(
      FinancialRecordStatus.RECONCILED
    )

    await expect(
      service.execute(
        {
          financialRecord: storedRecord(FinancialRecordStatus.RECONCILED),
          status: FinancialRecordStatus.VOID,
        } as never,
        { validateFinancialMonth: false }
      )
    ).rejects.toMatchObject({
      name: "RECONCILED_RECORD_CANNOT_BE_CANCELLED",
    })
    expect(financialRecords.upsert).not.toHaveBeenCalled()
    transactionRun.mockRestore()
  })

  it("still allows a non-reconciled record to be voided", async () => {
    const transactionRun = jest
      .spyOn(MongoTransaction, "run")
      .mockImplementation(async (callback) => callback({} as MongoTransaction))
    const { service, financialRecords } = build(FinancialRecordStatus.CLEARED)

    await service.execute(
      {
        financialRecord: storedRecord(FinancialRecordStatus.CLEARED),
        status: FinancialRecordStatus.VOID,
      } as never,
      { validateFinancialMonth: false }
    )

    expect(financialRecords.upsert).toHaveBeenCalledTimes(1)
    transactionRun.mockRestore()
  })
  it("does not create a missing or foreign financial record from a fabricated update payload", async () => {
    const { service, financialRecords, effects } = build()
    await expect(
      service.execute(
        {
          financialRecord: storedRecord(FinancialRecordStatus.PENDING),
          status: FinancialRecordStatus.CLEARED,
        },
        undefined,
        {} as never
      )
    ).rejects.toMatchObject({ name: "FINANCIAL_MOVEMENT_NOT_FOUND" })
    expect(financialRecords.one).toHaveBeenCalledWith(
      {
        churchId: "church-1",
        financialRecordId: "financial-record-1",
      },
      { transaction: {} }
    )
    expect(financialRecords.upsert).not.toHaveBeenCalled()
    expect(effects.applyRealization).not.toHaveBeenCalled()
  })
})
