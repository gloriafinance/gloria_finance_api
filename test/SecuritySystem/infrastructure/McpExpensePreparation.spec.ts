import { describe, expect, it, mock, spyOn } from "bun:test"
import { Client } from "@modelcontextprotocol/client"
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server"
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
import { MCP_EXPENSE_RECORD_TOOL_POLICY } from "@/SecuritySystem/infrastructure/mcp/McpExpenseRecordToolPolicy"
import {
  McpExpenseOperation,
  McpExpenseOperationStatus,
} from "@/SecuritySystem/domain/McpExpenseOperation"
import { createGloriaMcpExpenseCatalog } from "@/SecuritySystem/infrastructure/mcp/McpExpenseTools"
import { MCP_READ_OAUTH_SCOPES } from "@/SecuritySystem/infrastructure/mcp/GloriaMcpReadCatalog"
import { DatabaseTransaction } from "@/Shared/adapter"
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
  const read = mock(
    async (_filter: object) => null as McpExpenseOperation | null
  )
  const identity = mock(async () => ({ ...reference, name: "Synthetic actor" }))
  const authorizeHuman = mock(async () => {})
  const confirmPending = mock(async () => true)
  const record = mock(async () => {
    throw new Error("The ledger must not be invoked during preparation")
  })
  const preparation = new McpExpensePreparation(
    {
      one: read,
      create,
      confirmPending,
      cancelPending: async () => false,
    },
    {
      execute: identity,
    },
    {
      authorizeHuman,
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
    identity,
    authorizeHuman,
    confirmPending,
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
  it("registers delegated confirmation only when the separate record scope is enabled", () => {
    const f = fixture()
    const tools = createGloriaMcpExpenseCatalog(
      f.preparation,
      new URL("https://gloria.example.test/expense-confirmation"),
      true
    )
    expect(tools.map((tool) => tool.name)).toEqual([
      "list_expense_options",
      "prepare_expense",
      "get_expense_operation_status",
      "confirm_expense",
    ])
    expect(tools.at(-1)?.requirement).toEqual(MCP_EXPENSE_RECORD_TOOL_POLICY)
    expect(
      new McpToolRegistry(tools, [
        MCP_EXPENSE_TOOL_POLICY.scope,
        MCP_EXPENSE_RECORD_TOOL_POLICY.scope,
        "offline_access",
      ]).tools
    ).toEqual(tools)
  })
  it("rejects another grant/client and changed membership before recording", async () => {
    const f = fixture()
    const operation = McpExpenseOperation.create(reference, selection, now)
    const { operationId } = operation.toPrimitives()
    for (const other of [
      { ...reference, clientId: "different" },
      { ...reference, grantId: "different" },
    ]) {
      await expect(
        f.preparation.confirmDelegated(other, operationId)
      ).rejects.toThrow()
      expect(f.read).toHaveBeenLastCalledWith({ operationId, ...other })
    }
    f.identity.mockResolvedValueOnce({
      ...reference,
      churchId: "changed",
      name: "Synthetic",
    })
    await expect(
      f.preparation.confirmDelegated(reference, operationId)
    ).rejects.toThrow()
    expect(f.read).toHaveBeenCalledTimes(2)
    expect(f.record).not.toHaveBeenCalled()
  })
  it("rechecks delegated authorization even for expired operations and denies revoked grants", async () => {
    const f = fixture()
    const operation = McpExpenseOperation.create(
      reference,
      selection,
      new Date(0)
    )
    const { operationId } = operation.toPrimitives()
    f.read.mockResolvedValueOnce(operation)
    expect(
      await f.preparation.confirmDelegated(reference, operationId)
    ).toMatchObject({ status: "EXPIRED" })
    expect(f.authorizeHuman).toHaveBeenCalledWith(
      expect.objectContaining({ userId: reference.userId }),
      reference,
      MCP_EXPENSE_RECORD_TOOL_POLICY
    )
    f.read.mockResolvedValueOnce(operation)
    f.authorizeHuman.mockRejectedValueOnce(new Error("Revoked"))
    await expect(
      f.preparation.confirmDelegated(reference, operationId)
    ).rejects.toThrow("Revoked")
    expect(f.confirmPending).not.toHaveBeenCalled()
    expect(f.record).not.toHaveBeenCalled()
  })
  it("uses the existing transactional ledger and exact terminal receipt for delegated confirmation", async () => {
    const f = fixture()
    const operation = McpExpenseOperation.create(
      reference,
      selection,
      new Date()
    )
    const data = operation.toPrimitives()
    f.read.mockResolvedValueOnce(operation)
    f.record.mockResolvedValueOnce(undefined as never)
    const tx = {} as never
    const run = spyOn(DatabaseTransaction, "run").mockImplementation(
      async (callback) => callback(tx)
    )
    try {
      const result = await f.preparation.confirmDelegated(
        reference,
        data.operationId
      )
      expect(result.status).toBe("CONFIRMED")
      expect(f.record).toHaveBeenCalledTimes(1)
      const confirmed = McpExpenseOperation.fromPrimitives({
        ...data,
        status: McpExpenseOperationStatus.CONFIRMED,
        receipt: {
          financialRecordId: data.financialRecordId,
          confirmedAt: new Date(result.receipt!.confirmedAt),
        },
      })
      f.read.mockResolvedValueOnce(confirmed)
      expect(
        await f.preparation.confirmDelegated(reference, data.operationId)
      ).toEqual(result)
      expect(f.record).toHaveBeenCalledTimes(1)
    } finally {
      run.mockRestore()
    }
  })
  it("executes the registered confirm tool over the actual SDK and passes the exact reference", async () => {
    const f = fixture()
    const operation = McpExpenseOperation.create(
      reference,
      selection,
      new Date(0)
    )
    const { operationId } = operation.toPrimitives()
    f.read.mockResolvedValueOnce(operation)
    const tool = createGloriaMcpExpenseCatalog(
      f.preparation,
      new URL("https://gloria.example.test/expense-confirmation"),
      true
    ).find((t) => t.name === "confirm_expense")!
    const server = new McpServer({ name: "expense-test", version: "1.0.0" })
    tool.register(
      server,
      {
        token: "test",
        clientId: reference.clientId,
        scopes: [MCP_EXPENSE_RECORD_TOOL_POLICY.scope],
      },
      async () => reference,
      async (work) => work(),
      () => {}
    )
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair()
    const client = new Client({ name: "expense-test", version: "1.0.0" })
    try {
      await server.connect(serverTransport)
      await client.connect(clientTransport)
      const result = await client.callTool({
        name: "confirm_expense",
        arguments: { operationId },
      })
      expect(result.isError).not.toBe(true)
      expect(result.structuredContent?.status).toBe("EXPIRED")
      expect(f.read).toHaveBeenCalledWith({ operationId, ...reference })
      expect(
        (
          await client.callTool({
            name: "confirm_expense",
            arguments: { operationId, confirmed: true },
          })
        ).isError
      ).toBe(true)
      expect(f.record).not.toHaveBeenCalled()
    } finally {
      await client.close()
      await server.close()
    }
  })
  it("preserves first-party terminal receipt after a grant disconnect", async () => {
    const f = fixture()
    const draft = McpExpenseOperation.create(
      reference,
      selection,
      new Date()
    ).toPrimitives()
    const operation = McpExpenseOperation.fromPrimitives({
      ...draft,
      status: McpExpenseOperationStatus.CONFIRMED,
      receipt: {
        financialRecordId: draft.financialRecordId,
        confirmedAt: new Date(),
      },
    })
    f.read.mockResolvedValueOnce(operation)
    expect(
      await f.preparation.confirm(reference.userId, draft.operationId)
    ).toMatchObject({ status: "CONFIRMED" })
    expect(f.read).toHaveBeenCalledWith({
      operationId: draft.operationId,
      userId: reference.userId,
      churchId: reference.churchId,
    })
    expect(f.authorizeHuman).not.toHaveBeenCalled()
    expect(f.record).not.toHaveBeenCalled()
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
