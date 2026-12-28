import {
  FinanceRecord,
  FinancialRecordSource,
  FinancialRecordStatus,
  FinancialRecordType,
} from "@/Financial/domain"
import { UpdateFinancialRecord } from "@/Financial/applications/financeRecord/UpdateFinancialRecord"
import {
  AccountType,
  AvailabilityAccount,
  ConceptType,
  FinancialConcept,
} from "@/FinanceConfig/domain"
import { MongoTransaction } from "@abejarano/ts-mongodb-criteria"

describe("FinanceRecord", () => {
  for (const accountType of [AccountType.CASH, AccountType.BANK]) {
    for (const status of [
      FinancialRecordStatus.PENDING,
      FinancialRecordStatus.CLEARED,
      FinancialRecordStatus.RECONCILED,
      FinancialRecordStatus.VOID,
    ]) {
      it(`creates a ${accountType} record with only the timestamps of ${status}`, () => {
        const record = FinanceRecord.create({
          churchId: "church-1",
          amount: 100,
          date: new Date("2026-08-09"),
          type: FinancialRecordType.INCOME,
          status,
          source: FinancialRecordSource.MANUAL,
          createdBy: "user-1",
          availabilityAccount: AvailabilityAccount.create(
            "church-1",
            "Account",
            true,
            accountType,
            "R$"
          ),
          financialConcept: FinancialConcept.fromPrimitives({
            financialConceptId: "concept-1",
            churchId: "church-1",
            name: "Income",
            active: true,
            type: ConceptType.INCOME,
            statementCategory: "REVENUE",
          }),
        })

        const settled =
          status === FinancialRecordStatus.CLEARED ||
          status === FinancialRecordStatus.RECONCILED
        expect(record.getStatus()).toBe(status)
        expect(record.isSettled()).toBe(settled)
        if (settled) {
          expect(record.getClearedAt()).toBeInstanceOf(Date)
        } else {
          expect(record.getClearedAt()).toBeUndefined()
        }
        if (status === FinancialRecordStatus.RECONCILED) {
          expect(record.getReconciledAt()).toEqual(record.getClearedAt())
        } else {
          expect(record.getReconciledAt()).toBeUndefined()
        }
      })
    }
  }

  it("allows a DTO consumer to restore the aggregate identity explicitly", () => {
    const record = FinanceRecord.fromPrimitives({
      id: "6a789edd48ff2ab6f8fc3e9a",
      financialRecordId: "urn:financialRecord:financial-record-1",
      churchId: "church-1",
      amount: 100,
      date: new Date("2026-08-09"),
      type: FinancialRecordType.INCOME,
      status: FinancialRecordStatus.CLEARED,
      source: FinancialRecordSource.MANUAL,
      createdBy: "user-1",
      createdAt: new Date("2026-08-09"),
      updatedAt: new Date("2026-08-09"),
      availabilityAccount: {
        availabilityAccountId: "availability-1",
        accountName: "Main account",
        accountType: "BANK",
        symbol: "R$",
      },
      financialConcept: {
        id: "concept-db-id",
        financialConceptId: "concept-1",
        churchId: "church-1",
        name: "Concept",
        description: "Description",
        active: true,
        type: ConceptType.INCOME,
        statementCategory: "REVENUE",
        createdAt: new Date("2026-08-09"),
      },
    })

    expect(record.getId()).toBeUndefined()

    record.assignId("6a789edd48ff2ab6f8fc3e9a")

    expect(record.getId()).toBe("6a789edd48ff2ab6f8fc3e9a")
  })

  it("preserves persisted identity even if the DTO attempts to replace it", async () => {
    const record = FinanceRecord.fromPrimitives({
      financialRecordId: "urn:financialRecord:financial-record-1",
      churchId: "church-1",
      amount: 100,
      date: new Date("2026-08-09"),
      type: FinancialRecordType.INCOME,
      status: FinancialRecordStatus.CLEARED,
      source: FinancialRecordSource.MANUAL,
      createdBy: "user-1",
      createdAt: new Date("2026-08-09"),
      updatedAt: new Date("2026-08-09"),
      availabilityAccount: {
        availabilityAccountId: "availability-1",
        accountName: "Main account",
        accountType: "BANK",
        symbol: "R$",
      },
      financialConcept: {
        financialConceptId: "concept-1",
        churchId: "church-1",
        name: "Concept",
        description: "Description",
        active: true,
        type: ConceptType.INCOME,
        statementCategory: "REVENUE",
        createdAt: new Date("2026-08-09"),
      },
    })
    record.assignId("6a789edd48ff2ab6f8fc3e9a")
    const transactionRun = jest
      .spyOn(MongoTransaction, "run")
      .mockImplementation(async (callback) => callback({} as MongoTransaction))
    const financialRecordRepository = {
      one: jest.fn().mockResolvedValue(record),
      upsert: jest.fn(),
    }
    const useCase = new UpdateFinancialRecord(
      {} as any,
      financialRecordRepository as any,
      {} as any,
      { applyRealization: jest.fn() } as any
    )

    await useCase.execute(
      {
        financialRecord: {
          ...record.toPrimitives(),
          id: "forged-id",
          amount: 100000,
        },
        status: FinancialRecordStatus.VOID,
      },
      { validateFinancialMonth: false }
    )

    expect(financialRecordRepository.upsert).toHaveBeenCalledTimes(1)
    expect(financialRecordRepository.upsert.mock.calls[0][0].getId()).toBe(
      "6a789edd48ff2ab6f8fc3e9a"
    )
    expect(financialRecordRepository.upsert.mock.calls[0][0].getAmount()).toBe(
      100
    )
    transactionRun.mockRestore()
  })
})
