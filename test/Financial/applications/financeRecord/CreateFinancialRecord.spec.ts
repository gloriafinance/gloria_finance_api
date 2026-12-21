import { describe, expect, it, jest } from "bun:test"
import {
  AccountType,
  ConceptType,
  FinancialConcept,
} from "@/FinanceConfig/domain"
import {
  AvailabilityAccount,
  CostCenter,
  FinanceRecord,
  FinancialRecordOperationConflict,
  FinancialRecordSource,
  FinancialRecordStatus,
  FinancialRecordType,
} from "@/Financial/domain"
import { CreateFinancialRecord } from "@/Financial/applications/financeRecord/CreateFinancialRecord"
import { DatabaseTransaction } from "@/Shared/adapter"

function concept() {
  return FinancialConcept.fromPrimitives({
    financialConceptId: "concept-1",
    churchId: "church-1",
    name: "Expense",
    description: "Expense",
    active: true,
    type: ConceptType.OUTGO,
    statementCategory: "EXPENSE",
    createdAt: new Date("2026-10-01T00:00:00.000Z"),
  })
}

function account() {
  return AvailabilityAccount.fromPrimitives({
    availabilityAccountId: "account-1",
    churchId: "church-1",
    accountName: "Cash",
    accountType: AccountType.CASH,
    symbol: "R$",
    active: true,
    balance: 0,
  })
}

function costCenter() {
  return CostCenter.fromPrimitives({
    costCenterId: "cost-1",
    churchId: "church-1",
    name: "Administration",
    active: true,
  })
}

function args(overrides: Record<string, unknown> = {}) {
  return {
    financialRecordId: "urn:financialRecord:expense-1",
    churchId: "church-1",
    amount: 85.92,
    description: "Description one",
    date: new Date("2026-10-03T00:00:00.000Z"),
    financialRecordType: FinancialRecordType.OUTGO,
    source: FinancialRecordSource.AUTO,
    status: FinancialRecordStatus.CLEARED,
    financialConcept: concept(),
    availabilityAccount: account(),
    costCenter: costCenter(),
    createdBy: "user-1",
    voucher: "voucher-one",
    reference: { type: "TELEGRAM_EXPENSE", entityId: "operation-1" },
    ...overrides,
  }
}

function existingRecord(overrides: Record<string, unknown> = {}) {
  return FinanceRecord.create({
    financialRecordId: "urn:financialRecord:expense-1",
    churchId: "church-1",
    amount: 85.92,
    date: new Date("2026-10-03T00:00:00.000Z"),
    type: FinancialRecordType.OUTGO,
    status: FinancialRecordStatus.CLEARED,
    source: FinancialRecordSource.MANUAL,
    createdBy: "another-user",
    description: "Old description",
    voucher: "voucher-old",
    financialConcept: concept(),
    availabilityAccount: account(),
    costCenter: costCenter(),
    reference: { type: "TELEGRAM_EXPENSE", entityId: "operation-1" },
    ...overrides,
  })
}

function useCase(repository: Record<string, jest.Mock>) {
  return new CreateFinancialRecord(
    { one: jest.fn(async () => ({ isClosed: () => false })) } as never,
    repository as never,
    { applyRealization: jest.fn(async () => undefined) } as never
  )
}

describe("CreateFinancialRecord idempotency", () => {
  it("returns an equivalent existing record without comparing non-essential fields or applying effects", async () => {
    const record = existingRecord()
    const repository = {
      one: jest.fn(async () => record),
      upsert: jest.fn(),
    }
    const service = useCase(repository)

    const result = await service.execute(
      args({
        description: "New description",
        voucher: "voucher-new",
        source: FinancialRecordSource.IMPORTED,
        createdBy: "new-user",
      }) as never,
      {} as never
    )

    expect(result).toBe(record)
    expect(repository.upsert).not.toHaveBeenCalled()
  })

  it("raises a domain conflict when essential financial data differs", async () => {
    const repository = {
      one: jest.fn(async () => existingRecord()),
      upsert: jest.fn(),
    }
    const service = useCase(repository)

    await expect(
      service.execute(args({ amount: 99 }) as never, {} as never)
    ).rejects.toBeInstanceOf(FinancialRecordOperationConflict)
    expect(repository.upsert).not.toHaveBeenCalled()
  })

  it("includes recurring and banking references in equivalence", async () => {
    for (const field of [
      "recurringPaymentId",
      "recurringCompetence",
      "bankingExternalReference",
    ]) {
      const repository = {
        one: jest.fn(async () =>
          existingRecord({
            recurringPaymentId: "recurring-1",
            recurringCompetence: "2026-10",
            bankingExternalReference: "provider-1",
          })
        ),
        upsert: jest.fn(),
      }
      const service = useCase(repository)

      await expect(
        service.execute(
          args({
            recurringPaymentId: "recurring-1",
            recurringCompetence: "2026-10",
            bankingExternalReference: "provider-1",
            [field]: "different-value",
          }) as never,
          {} as never
        )
      ).rejects.toBeInstanceOf(FinancialRecordOperationConflict)
    }
  })

  it("never returns an identity belonging to another church", async () => {
    const repository = {
      one: jest.fn(async () => existingRecord()),
      upsert: jest.fn(),
    }
    const service = useCase(repository)

    await expect(
      service.execute(args({ churchId: "church-2" }) as never, {} as never)
    ).rejects.toBeInstanceOf(FinancialRecordOperationConflict)
  })

  it("propagates duplicate persistence errors to an external transaction owner", async () => {
    const duplicate = Object.assign(new Error("duplicate"), {
      code: 11000,
      index: "idx_financialRecordId",
    })
    const repository = {
      one: jest.fn(async () => null),
      upsert: jest.fn(async () => {
        throw duplicate
      }),
    }
    const service = useCase(repository)

    await expect(service.execute(args() as never, {} as never)).rejects.toBe(
      duplicate
    )
    expect(repository.one).toHaveBeenCalledTimes(1)
  })

  it("recovers and validates the committed winner for an identity duplicate", async () => {
    const winner = existingRecord()
    const duplicate = Object.assign(new Error("duplicate"), {
      code: 11000,
      index: "idx_financialRecordId",
    })
    const repository = {
      one: jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(winner),
      upsert: jest.fn(async () => {
        throw duplicate
      }),
    }
    const service = useCase(repository)
    const run = jest
      .spyOn(DatabaseTransaction, "run")
      .mockImplementation(async (callback) => callback({} as never))

    const result = await service.execute(args() as never)

    expect(result).toBe(winner)
    expect(repository.one).toHaveBeenCalledTimes(2)
    run.mockRestore()
  })

  it("does not recover unrelated duplicate indexes", async () => {
    const duplicate = Object.assign(new Error("duplicate"), {
      code: 11000,
      index: "idx_other",
    })
    const repository = {
      one: jest.fn(async () => null),
      upsert: jest.fn(async () => {
        throw duplicate
      }),
    }
    const service = useCase(repository)
    const run = jest
      .spyOn(DatabaseTransaction, "run")
      .mockImplementation(async (callback) => callback({} as never))

    await expect(service.execute(args() as never)).rejects.toBe(duplicate)
    expect(repository.one).toHaveBeenCalledTimes(1)
    run.mockRestore()
  })
})
