import { UpdateAvailabilityAccountBalanceJob } from "@/Financial/applications/jobs/UpdateAvailabilityAccountBalance.job"
import {
  AccountType,
  AvailabilityAccount,
  CostCenter,
  TypeOperationMoney,
} from "@/Financial/domain"
import type { IAvailabilityAccountMasterRepository } from "@/Financial/domain/interfaces"
import { UpdateCostCenterMasterJob } from "@/Financial/applications/jobs/UpdateCostCenterMaster.job"
import type { IAvailabilityAccountRepository } from "@/FinanceConfig/domain"
import type { ICostCenterMasterRepository } from "@/Financial/domain/interfaces"
import type { IFinancialConfigurationRepository } from "@/FinanceConfig/domain"

describe("financial effect idempotency", () => {
  it("applies one balance and one master movement for repeated execution", async () => {
    const account = AvailabilityAccount.create(
      "church-1",
      "Bank",
      true,
      AccountType.BANK,
      "R$",
      { bankId: "bank-1" },
      1000
    )
    let balance = 1000
    let masterOutput = 0
    const applied = new Set<string>()
    const masterApplied = new Set<string>()
    const accountRepository = {
      applyMovement: jest.fn(async (params) => {
        if (!applied.has(params.financialRecordId)) {
          applied.add(params.financialRecordId)
          balance -= params.amount
          account.decreaseBalance(params.amount)
        }
        return account
      }),
    } as unknown as jest.Mocked<IAvailabilityAccountRepository>
    const masterRepository = {
      applyMovement: jest.fn(async (params) => {
        if (!masterApplied.has(params.financialRecordId)) {
          masterApplied.add(params.financialRecordId)
          masterOutput += params.amount
        }
      }),
    } as unknown as jest.Mocked<IAvailabilityAccountMasterRepository>
    const job = new UpdateAvailabilityAccountBalanceJob(
      accountRepository,
      masterRepository
    )
    const args = {
      financialRecordId: "urn:financialRecord:purchase:1",
      churchId: "church-1",
      availabilityAccount: { availabilityAccountId: "account-1" },
      amount: 500,
      operationType: TypeOperationMoney.MONEY_OUT,
      period: { year: 2026, month: 12 },
    }

    await Promise.all([job.handle(args), job.handle(args)])

    expect(balance).toBe(500)
    expect(masterOutput).toBe(500)
    expect(applied.size).toBe(1)
    expect(masterApplied.size).toBe(1)
  })

  it("retries the master after the account balance was already committed", async () => {
    const account = AvailabilityAccount.create(
      "church-1",
      "Bank",
      true,
      AccountType.BANK,
      "R$",
      { bankId: "bank-1" },
      1000
    )
    let balance = 1000
    let failMaster = true
    let masterOutput = 0
    const applied = new Set<string>()
    const accountRepository = {
      applyMovement: jest.fn(async (params) => {
        if (!applied.has(params.financialRecordId)) {
          applied.add(params.financialRecordId)
          balance -= params.amount
        }
        return account
      }),
    } as unknown as jest.Mocked<IAvailabilityAccountRepository>
    const masterRepository = {
      applyMovement: jest.fn(async (params) => {
        if (failMaster) {
          failMaster = false
          throw new Error("master unavailable")
        }
        masterOutput += params.amount
      }),
    } as unknown as jest.Mocked<IAvailabilityAccountMasterRepository>
    const job = new UpdateAvailabilityAccountBalanceJob(
      accountRepository,
      masterRepository
    )
    const args = {
      financialRecordId: "urn:financialRecord:purchase:partial",
      churchId: "church-1",
      availabilityAccount: { availabilityAccountId: "account-1" },
      amount: 500,
      operationType: TypeOperationMoney.MONEY_OUT,
      period: { year: 2026, month: 12 },
    }

    await expect(job.handle(args)).rejects.toThrow("master unavailable")
    await job.handle(args)

    expect(balance).toBe(500)
    expect(masterOutput).toBe(500)
  })

  it("keeps cost-center totals idempotent across repeated jobs", async () => {
    const costCenter = CostCenter.fromPrimitives({
      costCenterId: "cost-center-1",
      name: "Operations",
      churchId: "church-1",
    })
    let total = 0
    const applied = new Set<string>()
    const configurationRepository = {
      findCostCenterByCostCenterId: jest.fn().mockResolvedValue(costCenter),
    } as unknown as jest.Mocked<IFinancialConfigurationRepository>
    const masterRepository = {
      applyMovement: jest.fn(async (params) => {
        if (!applied.has(params.financialRecordId)) {
          applied.add(params.financialRecordId)
          total += params.amount
        }
      }),
    } as unknown as jest.Mocked<ICostCenterMasterRepository>
    const job = new UpdateCostCenterMasterJob(
      configurationRepository,
      masterRepository
    )
    const args = {
      financialRecordId: "urn:financialRecord:purchase:cost-center",
      churchId: "church-1",
      costCenterId: "cost-center-1",
      amount: 500,
      availabilityAccount: {
        availabilityAccountId: "account-1",
        accountName: "Bank",
        accountType: AccountType.BANK,
        symbol: "R$",
      },
      period: { year: 2026, month: 12 },
    }

    await Promise.all([job.handle(args), job.handle(args)])

    expect(total).toBe(500)
    expect(applied.size).toBe(1)
  })
})
