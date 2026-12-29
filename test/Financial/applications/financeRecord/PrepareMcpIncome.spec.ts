import { describe, expect, it, mock } from "bun:test"
import { ListMcpIncomeOptions } from "@/Financial/applications/financeRecord/ListMcpIncomeOptions"
import type { IBankRepository } from "@/Banking/domain"
import { Bank } from "@/Banking/domain/Bank"
import {
  AccountType,
  AvailabilityAccount,
  ConceptType,
  FinancialConcept,
  type IAvailabilityAccountRepository,
  type IFinancialConceptRepository,
} from "@/FinanceConfig/domain"
import type { FinancialMonthValidator } from "@/ConsolidatedFinancial/applications/FinancialMonthValidator"
import { PrepareMcpIncome } from "@/Financial/applications/financeRecord/PrepareMcpIncome"
import { GetMcpIncomeOperationStatus } from "@/Financial/applications/financeRecord/GetMcpIncomeOperationStatus"
import {
  McpIncomeOperation,
  McpIncomeOperationStatus,
} from "@/Financial/domain/McpIncomeOperation"
import type { IMcpIncomeOperationRepository } from "@/Financial/domain/interfaces/McpIncomeOperationRepository.interface"
import {
  MCP_INCOME_OAUTH_SCOPES,
  createGloriaMcpIncomeCatalog,
} from "@/SecuritySystem/infrastructure/mcp/GloriaMcpIncomeCatalog"
import { MCP_READ_OAUTH_SCOPES } from "@/SecuritySystem/infrastructure/mcp/GloriaMcpReadCatalog"
import { McpToolRegistry } from "@/SecuritySystem/infrastructure/mcp/McpToolRegistry"

const reference = {
  userId: "synthetic-user",
  churchId: "synthetic-church",
  clientId: "synthetic-client",
  grantId: "4e188c64-2ad5-4c39-9e0a-84cf50b2564a",
}
const now = new Date()
const request = {
  availabilityAccountId: "cash-account",
  financialConceptId: "income-concept",
  amount: 1.125,
  symbol: "US$",
  date: new Date(now.toISOString().slice(0, 10)),
  description: "Synthetic detail",
}
const selection = {
  ...request,
  accountName: "Synthetic cash",
  financialConceptName: "Synthetic income",
}
function fixture(accountType = AccountType.CASH, connected = false) {
  const account = AvailabilityAccount.fromPrimitives({
    availabilityAccountId: request.availabilityAccountId,
    churchId: reference.churchId,
    accountName: selection.accountName,
    accountType,
    ...(accountType === AccountType.BANK && {
      source: { bankId: "manual-bank" },
    }),
    symbol: request.symbol,
    active: true,
    balance: 0,
    lastUpdate: null,
    createdAt: now,
  })
  const concept = FinancialConcept.fromPrimitives({
    financialConceptId: request.financialConceptId,
    churchId: reference.churchId,
    name: selection.financialConceptName,
    active: true,
    type: ConceptType.INCOME,
    statementCategory: "REVENUE",
    createdAt: now,
  })
  const accountOne = mock(async () => account)
  const bank = Bank.fromPrimitives({
    bankId: "manual-bank",
    churchId: reference.churchId,
    active: true,
    ...(connected && { provider: "ASAAS" }),
  })
  const bankOne = mock(async () => bank)
  const conceptOne = mock(async () => concept)
  const validate = mock(async () => {})
  const create = mock(async (_operation: McpIncomeOperation) => {})
  const useCase = new PrepareMcpIncome(
    { one: accountOne } as unknown as IAvailabilityAccountRepository,
    { one: conceptOne } as unknown as IFinancialConceptRepository,
    { validate } as unknown as FinancialMonthValidator,
    { create } as unknown as IMcpIncomeOperationRepository,
    { one: bankOne } as unknown as IBankRepository
  )
  return {
    useCase,
    accountOne,
    conceptOne,
    validate,
    create,
    bankOne,
    account,
    concept,
  }
}

describe("MCP income preparation", () => {
  it("composes an explicitly opted-in catalog without altering the read-only scopes", () => {
    const tools = createGloriaMcpIncomeCatalog(
      new URL("https://gloria.example.test/income-confirmation")
    )
    expect(tools.map((tool) => tool.name)).toEqual([
      "list_income_options",
      "prepare_income",
      "get_income_operation_status",
    ])
    expect(MCP_INCOME_OAUTH_SCOPES).toEqual([
      "mcp:income:prepare",
      "offline_access",
    ])
    expect(MCP_READ_OAUTH_SCOPES).not.toContain("mcp:income:prepare")
    expect(Object.isFrozen(tools)).toBe(true)
    expect(Object.isFrozen(MCP_INCOME_OAUTH_SCOPES)).toBe(true)
    expect(new McpToolRegistry(tools, MCP_INCOME_OAUTH_SCOPES).tools).toEqual(
      tools
    )
    expect(() => new McpToolRegistry(tools, MCP_READ_OAUTH_SCOPES)).toThrow()
  })

  it("uses the exact typed catalog queries, period check, and only creates a draft", async () => {
    const f = fixture()
    const operation = await f.useCase.execute(reference, request)
    expect(f.accountOne).toHaveBeenCalledWith({
      churchId: reference.churchId,
      availabilityAccountId: request.availabilityAccountId,
      active: true,
      accountType: AccountType.CASH,
    })
    expect(f.conceptOne).toHaveBeenCalledWith({
      churchId: reference.churchId,
      financialConceptId: request.financialConceptId,
      active: true,
      type: ConceptType.INCOME,
    })
    expect(f.validate).toHaveBeenCalledTimes(1)
    expect(f.validate).toHaveBeenCalledWith({
      churchId: reference.churchId,
      year: request.date.getUTCFullYear(),
      month: request.date.getUTCMonth() + 1,
    })
    expect(f.create).toHaveBeenCalledTimes(1)
    expect(f.create).toHaveBeenCalledWith(operation)
    const draft = operation.toPrimitives()
    expect(draft).toMatchObject({
      ...reference,
      ...selection,
      status: "PENDING",
    })
    expect(draft.financialRecordId).toBe(
      "urn:financialRecord:" + draft.operationId
    )
    expect(draft.expiresAt.getTime() - draft.createdAt.getTime()).toBe(900000)
    expect(draft).not.toHaveProperty("receipt")
  })

  it("rejects a future date before catalog reads and currency mismatch before any draft write", async () => {
    const f = fixture()
    const tomorrow = new Date(request.date.getTime() + 86400000)
    await expect(
      f.useCase.execute(reference, { ...request, date: tomorrow })
    ).rejects.toThrow("future date")
    expect(f.accountOne).toHaveBeenCalledTimes(0)
    await expect(
      f.useCase.execute(reference, { ...request, symbol: "R$" })
    ).rejects.toThrow("requested currency")
    expect(f.validate).toHaveBeenCalledTimes(0)
    expect(f.create).toHaveBeenCalledTimes(0)
  })

  it("allows only a manually linked active BANK with explicit authorization", async () => {
    const f = fixture(AccountType.BANK)
    await expect(f.useCase.execute(reference, request)).rejects.toThrow(
      "unavailable"
    )
    expect(f.bankOne).not.toHaveBeenCalled()
    const operation = await f.useCase.execute(reference, request, true)
    expect(operation.toPrimitives()).toMatchObject({
      bankId: "manual-bank",
      status: "PENDING",
    })
    expect(f.bankOne).toHaveBeenCalledWith(
      { churchId: reference.churchId, bankId: "manual-bank" },
      { transaction: undefined }
    )
    const integrated = fixture(AccountType.BANK, true)
    await expect(
      integrated.useCase.execute(reference, request, true)
    ).rejects.toThrow("unavailable")
    expect(integrated.create).not.toHaveBeenCalled()
    const wallet = fixture(AccountType.WALLET)
    await expect(
      wallet.useCase.execute(reference, request, true)
    ).rejects.toThrow("unavailable")
  })

  it("does not list banks for old grants and excludes connected provider banks", async () => {
    const f = fixture(AccountType.BANK)
    const cash = fixture().account
    const many = mock(async (filter: any) =>
      filter.accountType === AccountType.CASH ? [cash] : [f.account]
    )
    const options = new ListMcpIncomeOptions(
      { many } as unknown as IAvailabilityAccountRepository,
      {
        many: async () => [f.concept],
      } as unknown as IFinancialConceptRepository,
      { one: f.bankOne }
    )
    expect((await options.execute(reference.churchId)).accounts).toEqual([
      expect.objectContaining({ accountType: AccountType.CASH }),
    ])
    expect(f.bankOne).not.toHaveBeenCalled()
    expect(
      (await options.execute(reference.churchId, true)).accounts.map(
        (a) => a.accountType
      )
    ).toEqual([AccountType.CASH, AccountType.BANK])
    f.bankOne.mockImplementation(async () =>
      Bank.fromPrimitives({
        bankId: "manual-bank",
        churchId: reference.churchId,
        active: true,
        provider: "ASAAS",
      })
    )
    expect(
      (await options.execute(reference.churchId, true)).accounts.map(
        (a) => a.accountType
      )
    ).toEqual([AccountType.CASH])
  })

  it("uses a logical expiry boundary and exact owner/grant lookup, never inventing a receipt", async () => {
    const operation = McpIncomeOperation.create(reference, selection, now)
    const data = operation.toPrimitives()
    expect(operation.statusAt(new Date(data.expiresAt.getTime() - 1))).toBe(
      McpIncomeOperationStatus.PENDING
    )
    expect(operation.statusAt(data.expiresAt)).toBe(
      McpIncomeOperationStatus.EXPIRED
    )
    expect(operation.toPrimitives().status).toBe(
      McpIncomeOperationStatus.PENDING
    )
    const one = mock(async () => operation)
    const useCase = new GetMcpIncomeOperationStatus({
      one,
    } as unknown as IMcpIncomeOperationRepository)
    expect(await useCase.execute(reference, data.operationId)).toEqual({
      operationId: data.operationId,
      status: "PENDING",
      expiresAt: data.expiresAt.toISOString(),
    })
    expect(one).toHaveBeenCalledWith({
      operationId: data.operationId,
      ...reference,
    })
    const confirmed = McpIncomeOperation.fromPrimitives({
      ...data,
      status: McpIncomeOperationStatus.CONFIRMED,
      receipt: { financialRecordId: data.financialRecordId, confirmedAt: now },
    })
    const completed = new GetMcpIncomeOperationStatus({
      one: async () => confirmed,
    } as unknown as IMcpIncomeOperationRepository)
    expect(await completed.execute(reference, data.operationId)).toEqual({
      operationId: data.operationId,
      status: "CONFIRMED",
      expiresAt: data.expiresAt.toISOString(),
      receipt: {
        financialRecordId: data.financialRecordId,
        confirmedAt: now.toISOString(),
      },
    })
  })
})
