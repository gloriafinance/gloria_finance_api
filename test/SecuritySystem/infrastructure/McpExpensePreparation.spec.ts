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
import {
  SearchAvailabilityAccount,
  FindFinancialConceptByChurchIdAndFinancialConceptId,
  FindCostCenterByCostCenterId,
} from "@/FinanceConfig/applications"
import {
  McpExpensePreparation,
  expenseOperationStatus,
} from "@/SecuritySystem/infrastructure/mcp/McpExpensePreparation"
import { MCP_EXPENSE_TOOL_POLICY } from "@/SecuritySystem/infrastructure/mcp/McpExpenseToolPolicy"
import {
  McpExpenseOperation,
  McpExpenseOperationStatus,
} from "@/SecuritySystem/domain/McpExpenseOperation"
import { createGloriaMcpExpenseCatalog } from "@/SecuritySystem/infrastructure/mcp/McpExpenseTools"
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
  const create = mock(async (_operation: McpExpenseOperation) => {})
  const read = mock(async () => null as McpExpenseOperation | null)
  const record = mock(async () => {
    throw new Error("The ledger must not be invoked during preparation")
  })
  const preparation = new McpExpensePreparation(
    {
      one: read,
      create,
      confirmPending: async () => false,
      cancelPending: async () => false,
    },
    {
      execute: async () => {
        throw new Error("Browser identity is not used during preparation")
      },
    },
    {
      authorizeHuman: async () => {
        throw new Error("MCP authorization was already admitted")
      },
    },
    MCP_EXPENSE_TOOL_POLICY,
    new SearchAvailabilityAccount({
      one: accountOne,
    } as unknown as IAvailabilityAccountRepository),
    new FindFinancialConceptByChurchIdAndFinancialConceptId({
      one: conceptOne,
    } as unknown as IFinancialConceptRepository),
    new FindCostCenterByCostCenterId({
      findCostCenterByCostCenterId: centerOne,
    } as unknown as IFinancialConfigurationRepository),
    { execute: record }
  )
  return {
    preparation,
    accountOne,
    conceptOne,
    centerOne,
    create,
    read,
    record,
  }
}

describe("MCP expense adapter", () => {
  it("registers only the three explicitly scoped tools", () => {
    const f = fixture()
    const tools = createGloriaMcpExpenseCatalog(
      f.preparation,
      new URL("https://gloria.example.test/expense-confirmation")
    )
    expect(tools.map((tool) => tool.name)).toEqual([
      "list_expense_options",
      "prepare_expense",
      "get_expense_operation_status",
    ])
    expect(MCP_READ_OAUTH_SCOPES).not.toContain(MCP_EXPENSE_TOOL_POLICY.scope)
    expect(
      new McpToolRegistry(tools, [
        MCP_EXPENSE_TOOL_POLICY.scope,
        "offline_access",
      ]).tools
    ).toEqual(tools)
    expect(() => new McpToolRegistry(tools, MCP_READ_OAUTH_SCOPES)).toThrow()
  })
  it("uses existing exact tenant catalogue lookups and creates only the protocol draft", async () => {
    const f = fixture()
    const draft = await f.preparation.prepare(reference, request)
    expect(f.accountOne).toHaveBeenCalledWith(
      {
        churchId: reference.churchId,
        availabilityAccountId: request.availabilityAccountId,
        active: true,
      },
      { transaction: undefined }
    )
    expect(f.conceptOne).toHaveBeenCalledWith(
      {
        churchId: reference.churchId,
        financialConceptId: request.financialConceptId,
        active: true,
      },
      { transaction: undefined }
    )
    expect(f.centerOne).toHaveBeenCalledWith(
      request.costCenterId,
      reference.churchId,
      undefined
    )
    expect(f.create).toHaveBeenCalledWith(draft)
    expect(f.record).not.toHaveBeenCalled()
    expect(draft.toPrimitives()).toMatchObject({
      ...reference,
      ...selection,
      status: "PENDING",
    })
  })
  it("rejects currency mismatch without recording a draft or ledger", async () => {
    const f = fixture()
    await expect(
      f.preparation.prepare(reference, { ...request, symbol: "R$" })
    ).rejects.toThrow("requested currency")
    expect(f.create).not.toHaveBeenCalled()
    expect(f.record).not.toHaveBeenCalled()
  })
  it("keeps ledger receipt isolated and reads only the exact grant-bound operation", async () => {
    const f = fixture()
    const operation = McpExpenseOperation.create(reference, selection, now)
    const draft = operation.toPrimitives()
    expect(operation.statusAt(draft.expiresAt)).toBe(
      McpExpenseOperationStatus.EXPIRED
    )
    expect(expenseOperationStatus(operation)).not.toHaveProperty("receipt")
    f.read.mockResolvedValueOnce(operation)
    expect(
      await f.preparation.status(reference, draft.operationId)
    ).toMatchObject({ operationId: draft.operationId, status: "PENDING" })
    expect(f.read).toHaveBeenCalledWith({
      operationId: draft.operationId,
      ...reference,
    })
  })
})
