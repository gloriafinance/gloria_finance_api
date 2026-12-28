import { describe, expect, it, mock } from "bun:test"
import {
  AccountType,
  AvailabilityAccount,
  CostCenter,
  type IFinancialConfigurationRepository,
  ConceptType,
  FinancialConcept,
  type IAvailabilityAccountRepository,
  type IFinancialConceptRepository,
} from "@/FinanceConfig/domain"
import type { FinancialMonthValidator } from "@/ConsolidatedFinancial/applications/FinancialMonthValidator"
import { PrepareMcpExpense } from "@/Financial/applications/financeRecord/PrepareMcpExpense"
import { GetMcpExpenseOperationStatus } from "@/Financial/applications/financeRecord/GetMcpExpenseOperationStatus"
import {
  McpExpenseOperation,
  McpExpenseOperationStatus,
} from "@/Financial/domain/McpExpenseOperation"
import type { IMcpExpenseOperationRepository } from "@/Financial/domain/interfaces/McpExpenseOperationRepository.interface"
import {
  MCP_EXPENSE_OAUTH_SCOPES,
  createGloriaMcpExpenseCatalog,
} from "@/SecuritySystem/infrastructure/mcp/GloriaMcpExpenseCatalog"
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
  financialConceptId: "expense-concept",
  costCenterId: "center-id",
  amount: 1.125,
  symbol: "US$",
  date: new Date(now.toISOString().slice(0, 10)),
  description: "Synthetic detail",
}
const selection = {
  ...request,
  accountName: "Synthetic cash",
  financialConceptName: "Synthetic expense",
  costCenterName: "Administration",
  accountType: AccountType.CASH,
}
function fixture() {
  const account = AvailabilityAccount.fromPrimitives({
    availabilityAccountId: request.availabilityAccountId,
    churchId: reference.churchId,
    accountName: selection.accountName,
    accountType: AccountType.CASH,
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
    type: ConceptType.OUTGO,
    statementCategory: "REVENUE",
    createdAt: now,
  })
  const center = CostCenter.fromPrimitives({
    costCenterId: request.costCenterId,
    churchId: reference.churchId,
    name: selection.costCenterName,
    active: true,
  })
  const centerOne = mock(async () => center)
  const accountOne = mock(async () => account)
  const conceptOne = mock(async () => concept)
  const validate = mock(async () => {})
  const create = mock(async (_operation: McpExpenseOperation) => {})
  const useCase = new PrepareMcpExpense(
    { one: accountOne } as unknown as IAvailabilityAccountRepository,
    { one: conceptOne } as unknown as IFinancialConceptRepository,
    {
      findCostCenterByCostCenterId: centerOne,
    } as unknown as IFinancialConfigurationRepository,
    { validate } as unknown as FinancialMonthValidator,
    { create } as unknown as IMcpExpenseOperationRepository
  )
  return { useCase, accountOne, conceptOne, centerOne, validate, create }
}

describe("MCP expense preparation", () => {
  it("composes an explicitly opted-in catalog without altering the read-only scopes", () => {
    const tools = createGloriaMcpExpenseCatalog(
      new URL("https://gloria.example.test/expense-confirmation")
    )
    expect(tools.map((tool) => tool.name)).toEqual([
      "list_expense_options",
      "prepare_expense",
      "get_expense_operation_status",
    ])
    expect(MCP_EXPENSE_OAUTH_SCOPES).toEqual([
      "mcp:expense:prepare",
      "offline_access",
    ])
    expect(MCP_READ_OAUTH_SCOPES).not.toContain("mcp:expense:prepare")
    expect(Object.isFrozen(tools)).toBe(true)
    expect(Object.isFrozen(MCP_EXPENSE_OAUTH_SCOPES)).toBe(true)
    expect(new McpToolRegistry(tools, MCP_EXPENSE_OAUTH_SCOPES).tools).toEqual(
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
    })
    expect(f.conceptOne).toHaveBeenCalledWith({
      churchId: reference.churchId,
      financialConceptId: request.financialConceptId,
      active: true,
      type: ConceptType.OUTGO,
    })
    expect(f.centerOne).toHaveBeenCalledWith(
      request.costCenterId,
      reference.churchId
    )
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

  it("uses a logical expiry boundary and exact owner/grant lookup, never inventing a receipt", async () => {
    const operation = McpExpenseOperation.create(reference, selection, now)
    const data = operation.toPrimitives()
    expect(operation.statusAt(new Date(data.expiresAt.getTime() - 1))).toBe(
      McpExpenseOperationStatus.PENDING
    )
    expect(operation.statusAt(data.expiresAt)).toBe(
      McpExpenseOperationStatus.EXPIRED
    )
    expect(operation.toPrimitives().status).toBe(
      McpExpenseOperationStatus.PENDING
    )
    const one = mock(async () => operation)
    const useCase = new GetMcpExpenseOperationStatus({
      one,
    } as unknown as IMcpExpenseOperationRepository)
    expect(await useCase.execute(reference, data.operationId)).toEqual({
      operationId: data.operationId,
      status: "PENDING",
      expiresAt: data.expiresAt.toISOString(),
    })
    expect(one).toHaveBeenCalledWith({
      operationId: data.operationId,
      ...reference,
    })
    const confirmed = McpExpenseOperation.fromPrimitives({
      ...data,
      status: McpExpenseOperationStatus.CONFIRMED,
      receipt: { financialRecordId: data.financialRecordId, confirmedAt: now },
    })
    const completed = new GetMcpExpenseOperationStatus({
      one: async () => confirmed,
    } as unknown as IMcpExpenseOperationRepository)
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
