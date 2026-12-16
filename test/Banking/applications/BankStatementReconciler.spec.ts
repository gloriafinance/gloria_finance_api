import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test"
import { BankStatementReconciler } from "@/Banking/applications/BankStatementReconciler"
import {
  Bank,
  BankStatement,
  BankStatementDirection,
  BankStatementStatus,
  IBankStatementRepository,
} from "@/Banking/domain"
import {
  FinanceRecord,
  ConceptType,
  FinancialRecordSource,
  FinancialRecordStatus,
  FinancialRecordType,
  StatementCategory,
} from "@/Financial/domain"
import { IFinancialRecordRepository } from "@/Financial/domain/interfaces"
import { MongoTransaction } from "@abejarano/ts-mongodb-criteria"

const createBank = () =>
  Bank.fromPrimitives({
    bankId: "bank-1",
    name: "Test Bank",
    tag: "TB",
    churchId: "church-1",
    accountType: "CHECKING",
    active: true,
    addressInstancePayment: "",
    bankInstruction: "",
  })

const createStatement = (
  overrides: Partial<ReturnType<BankStatement["toPrimitives"]>> = {}
) => {
  const bank = createBank()

  return BankStatement.create({
    bank,
    availabilityAccount: {
      accountName: "Main",
      availabilityAccountId: "availability-1",
    },
    bankRefId: "ref-1",
    postedAt: overrides.postedAt ?? new Date("2024-05-10T12:00:00Z"),
    amount: overrides.amount ?? 100,
    description: "Payment",
    direction: overrides.direction ?? BankStatementDirection.INCOME,
    fitId: overrides.fitId ?? "fit-1",
    hash: overrides.hash ?? "hash-1",
    month: 5,
    year: 2024,
    raw: {},
  })
}

const createFinancialRecord = (
  overrides: Partial<ReturnType<FinanceRecord["toPrimitives"]>> & {
    availabilityAccountId?: string
  } = {}
) =>
  FinanceRecord.fromPrimitives({
    id: "fr-db-id",
    financialRecordId: overrides.financialRecordId ?? "fr-1",
    financialConcept: overrides.financialConcept ?? {
      id: "concept-db-id",
      financialConceptId: "concept-1",
      name: "Income concept",
      description: "",
      active: true,
      type: ConceptType.INCOME,
      statementCategory: StatementCategory.OPEX,
      createdAt: new Date(),
      churchId: "church-1",
    },
    churchId: overrides.churchId ?? "church-1",
    amount: overrides.amount ?? 100,
    date: overrides.date ?? new Date("2024-05-10T00:00:00Z"),
    type: overrides.type ?? FinancialRecordType.INCOME,
    availabilityAccount:
      overrides.availabilityAccount ?? {
        availabilityAccountId:
          overrides.availabilityAccountId ?? "availability-1",
        accountName: "Main",
        accountType: "CHECKING" as any,
        symbol: "R$",
      },
    description: "Income",
    source: FinancialRecordSource.AUTO,
    status: overrides.status ?? FinancialRecordStatus.PENDING,
    createdAt: new Date(),
    updatedAt: new Date(),
  })

describe("BankStatementReconciler", () => {
  const bankStatementRepository = {
    updateStatus: jest.fn(),
  } as unknown as jest.Mocked<IBankStatementRepository>

  const financialRecordRepository = {
    one: jest.fn(),
  } as unknown as jest.Mocked<IFinancialRecordRepository>

  const updateFinancialRecord = {
    execute: jest.fn(),
  } as any

  const reconciler = new BankStatementReconciler(
    bankStatementRepository,
    financialRecordRepository,
    updateFinancialRecord
  )

  beforeEach(() => {
    jest.clearAllMocks()
    jest
      .spyOn(MongoTransaction, "run")
      .mockImplementation(async (callback) => callback({} as MongoTransaction))
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it("reconciles a matching bank statement automatically", async () => {
    const statement = createStatement()
    const record = createFinancialRecord()
    financialRecordRepository.one.mockResolvedValueOnce(record)

    const result = await reconciler.execute(statement)

    expect(result).toEqual({ matched: true, financialRecordId: "fr-1" })
    expect(statement.getReconciliationStatus()).toBe(
      BankStatementStatus.RECONCILED
    )
    expect(statement.getFinancialRecordId()).toBe("fr-1")
    expect(bankStatementRepository.updateStatus).toHaveBeenCalledWith(
      statement.getBankStatementId(),
      BankStatementStatus.RECONCILED,
      "fr-1",
      expect.anything()
    )
    expect(financialRecordRepository.one).toHaveBeenCalledWith(
      expect.objectContaining({
        churchId: "church-1",
        amount: 100,
        "availabilityAccount.availabilityAccountId": "availability-1",
      }),
      expect.objectContaining({ transaction: expect.anything() })
    )
    expect(updateFinancialRecord.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        status: FinancialRecordStatus.RECONCILED,
      }),
      undefined,
      expect.anything()
    )
  })

  it("marks statement as unmatched when no compatible record is found", async () => {
    const statement = createStatement({
      postedAt: new Date("2024-05-10T00:00:00Z"),
      amount: 150,
    })
    financialRecordRepository.one.mockResolvedValueOnce(null)

    const result = await reconciler.execute(statement)

    expect(result).toEqual({ matched: false })
    expect(statement.getReconciliationStatus()).toBe(
      BankStatementStatus.UNMATCHED
    )
    expect(statement.getFinancialRecordId()).toBeUndefined()
    expect(bankStatementRepository.updateStatus).toHaveBeenCalledWith(
      statement.getBankStatementId(),
      BankStatementStatus.UNMATCHED,
      undefined,
      expect.anything()
    )
    expect(updateFinancialRecord.execute).not.toHaveBeenCalled()
  })
})
