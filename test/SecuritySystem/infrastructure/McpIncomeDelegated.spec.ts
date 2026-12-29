import { describe, expect, it, mock } from "bun:test"
import { Client } from "@modelcontextprotocol/client"
import {
  InMemoryTransport,
  McpServer,
  type AuthInfo,
} from "@modelcontextprotocol/server"
import {
  McpIncomeOperation,
  McpIncomeOperationStatus,
} from "@/Financial/domain/McpIncomeOperation"
import { incomeOperationStatus } from "@/Financial/applications/financeRecord/GetMcpIncomeOperationStatus"
import type { McpToolRequirement } from "@/SecuritySystem/applications/mcp/AuthorizeMcpTool"
import { createConfirmIncomeTool } from "@/SecuritySystem/infrastructure/mcp/McpIncomeTools"
import { createGloriaMcpIncomeCatalog } from "@/SecuritySystem/infrastructure/mcp/GloriaMcpIncomeCatalog"
import {
  MCP_INCOME_TOOL_POLICY,
  MCP_INCOME_RECORD_TOOL_POLICY,
  MCP_INCOME_BANK_TOOL_POLICY,
} from "@/SecuritySystem/infrastructure/mcp/McpIncomeToolPolicy"
import {
  McpToolDenied,
  McpToolRegistry,
} from "@/SecuritySystem/infrastructure/mcp/McpToolRegistry"

const binding = {
  userId: "synthetic-user",
  churchId: "synthetic-church",
  clientId: "synthetic-client",
  grantId: "4e188c64-2ad5-4c39-9e0a-84cf50b2564a",
}
const selection = {
  availabilityAccountId: "cash",
  accountName: "Cash",
  financialConceptId: "income",
  financialConceptName: "Received",
  symbol: "R$",
  amount: 1,
  date: new Date("2026-01-01"),
  description: "Synthetic income",
}

describe("MCP delegated received CASH income", () => {
  it("registers the separate write scope only with delegated composition", () => {
    const page = new URL("https://gloria.example.test/income-confirmation")
    const management = {
      confirmDelegated: mock(async () => {
        throw new Error("Unexpected confirmation")
      }),
    }
    const scopes = [
      MCP_INCOME_TOOL_POLICY.scope,
      MCP_INCOME_RECORD_TOOL_POLICY.scope,
    ]
    expect(createGloriaMcpIncomeCatalog(page).map((t) => t.name)).not.toContain(
      "confirm_income"
    )
    const tools = createGloriaMcpIncomeCatalog(page, management)
    expect(tools.map((t) => t.name)).toEqual([
      "list_income_options",
      "prepare_income",
      "get_income_operation_status",
      "confirm_income",
    ])
    expect(tools.at(-1)?.requirement).toEqual(MCP_INCOME_RECORD_TOOL_POLICY)
    expect(
      () => new McpToolRegistry(tools, [MCP_INCOME_TOOL_POLICY.scope])
    ).toThrow()
    expect(new McpToolRegistry(tools, scopes).tools).toEqual(tools)
  })

  it("uses the exact immutable binding before invoking the existing confirmation, and replays the same receipt", async () => {
    let operation = McpIncomeOperation.create(binding, selection, new Date())
    const data = operation.toPrimitives()
    const id = data.operationId
    const read = mock(async (filter: Record<string, unknown>) =>
      Object.entries(filter).every(
        ([key, value]) =>
          operation.toPrimitives()[key as keyof typeof data] === value
      )
        ? operation
        : null
    )
    const confirm = mock(
      async (reference: typeof binding, operationId: string) => {
        expect(operationId).toBe(id)
        const current = await read({ operationId, ...reference })
        if (!current) throw new Error("not found")
        if (current.statusAt(new Date()) !== McpIncomeOperationStatus.PENDING)
          return incomeOperationStatus(current)
        expect(reference).toEqual(binding)
        operation = McpIncomeOperation.fromPrimitives({
          ...data,
          status: McpIncomeOperationStatus.CONFIRMED,
          receipt: {
            financialRecordId: data.financialRecordId,
            confirmedAt: new Date(),
          },
        })
        return incomeOperationStatus(operation)
      }
    )
    let current = binding
    let revoked = false
    const authorize = mock(
      async (_auth: AuthInfo, requirement: McpToolRequirement) => {
        expect(requirement).toEqual(MCP_INCOME_RECORD_TOOL_POLICY)
        if (revoked) throw new McpToolDenied()
        return current
      }
    )
    const tool = createConfirmIncomeTool({ confirmDelegated: confirm })
    const server = new McpServer({ name: "income-test", version: "1.0.0" })
    tool.register(
      server,
      {
        token: "test",
        clientId: binding.clientId,
        scopes: [MCP_INCOME_RECORD_TOOL_POLICY.scope],
      },
      authorize,
      async (work) => work(),
      () => {}
    )
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair()
    const client = new Client({ name: "income-test", version: "1.0.0" })
    const call = (args: Record<string, unknown> = { operationId: id }) =>
      client.callTool({ name: "confirm_income", arguments: args })
    try {
      await server.connect(serverTransport)
      await client.connect(clientTransport)
      const { tools } = await client.listTools()
      expect(tools[0]?._meta?.["openai/fileParams"]).toEqual(["file"])
      expect(tools[0]?.annotations).toEqual({
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: false,
        idempotentHint: true,
      })
      for (const patch of [
        { clientId: "another" },
        { grantId: "another" },
        { userId: "another" },
        { churchId: "another" },
      ]) {
        current = { ...binding, ...patch }
        expect((await call()).isError).toBe(true)
        expect(read).toHaveBeenLastCalledWith({ operationId: id, ...current })
      }
      current = binding
      expect((await call({ operationId: id, confirmed: true })).isError).toBe(
        true
      )
      expect(confirm).toHaveBeenCalledTimes(4)
      revoked = true
      expect((await call()).isError).toBe(true)
      expect(confirm).toHaveBeenCalledTimes(4)
      revoked = false
      const result = await call()
      expect(result.isError).not.toBe(true)
      expect(result.structuredContent?.status).toBe("CONFIRMED")
      expect(result.structuredContent?.receipt).toMatchObject({
        financialRecordId: data.financialRecordId,
      })
      expect((await call()).structuredContent).toEqual(result.structuredContent)
      expect(confirm).toHaveBeenCalledTimes(6)
      current = { ...binding, grantId: "new-generation" }
      expect((await call()).isError).toBe(true)
      current = binding
      revoked = true
      expect((await call()).isError).toBe(true)
      expect(confirm).toHaveBeenCalledTimes(7)
      revoked = false
      operation = McpIncomeOperation.fromPrimitives({
        ...data,
        status: McpIncomeOperationStatus.PENDING,
        expiresAt: new Date(0),
      })
      expect((await call()).structuredContent?.status).toBe("EXPIRED")
      operation = McpIncomeOperation.fromPrimitives({
        ...data,
        status: McpIncomeOperationStatus.CANCELLED,
      })
      expect((await call()).structuredContent?.status).toBe("CANCELLED")
      expect(confirm).toHaveBeenCalledTimes(9)
    } finally {
      await client.close()
      await server.close()
    }
  })
})

describe("MCP income additional bank scope", () => {
  it("checks BANK permission using the actual token before passing it to the adapter", async () => {
    const operation = McpIncomeOperation.create(binding, selection, new Date())
    const data = operation.toPrimitives()
    for (const allowBank of [false, true]) {
      let revoked = false
      const confirmDelegated = mock(
        async (
          _ref: typeof binding,
          _id: string,
          bank: boolean,
          attachment?: { upload: () => Promise<string> }
        ) => {
          expect(bank).toBe(allowBank)
          expect(attachment?.upload).toBeFunction()
          return incomeOperationStatus(operation)
        }
      )
      const authorize = mock(
        async (_auth: AuthInfo, policy: McpToolRequirement) => {
          if (policy.scope === MCP_INCOME_BANK_TOOL_POLICY.scope && revoked)
            throw new McpToolDenied()
          return binding
        }
      )
      const server = new McpServer({ name: "scope-test", version: "1" })
      createConfirmIncomeTool({ confirmDelegated } as never).register(
        server,
        {
          token: "synthetic",
          clientId: binding.clientId,
          scopes: [
            MCP_INCOME_RECORD_TOOL_POLICY.scope,
            ...(allowBank ? [MCP_INCOME_BANK_TOOL_POLICY.scope] : []),
          ],
        },
        authorize,
        async (work) => work(),
        () => {}
      )
      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair()
      const client = new Client({ name: "scope-test", version: "1" })
      try {
        await server.connect(serverTransport)
        await client.connect(clientTransport)
        const args = {
          operationId: data.operationId,
          file: {
            download_url: "https://example.invalid/file",
            file_id: "synthetic",
          },
        }
        expect(
          (await client.callTool({ name: "confirm_income", arguments: args }))
            .isError
        ).not.toBe(true)
        expect(confirmDelegated).toHaveBeenCalledTimes(1)
        expect(authorize).toHaveBeenCalledTimes(allowBank ? 2 : 1)
        if (allowBank) {
          expect(authorize).toHaveBeenLastCalledWith(
            expect.anything(),
            MCP_INCOME_BANK_TOOL_POLICY
          )
          revoked = true
          expect(
            (await client.callTool({ name: "confirm_income", arguments: args }))
              .isError
          ).toBe(true)
          expect(confirmDelegated).toHaveBeenCalledTimes(1)
        }
      } finally {
        await client.close()
        await server.close()
      }
    }
  })
})
