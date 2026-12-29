import { describe, expect, it, mock, spyOn } from "bun:test"
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client"
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server"
import { AccountType } from "@/FinanceConfig/domain"
import {
  McpPurchaseOperation,
  McpPurchaseOperationStatus,
} from "@/SecuritySystem/domain/McpPurchaseOperation"
import type { IMcpPurchaseOperationRepository } from "@/SecuritySystem/domain/interfaces/McpPurchaseOperationRepository.interface"
import type { ResolveMcpIdentity } from "@/SecuritySystem/applications/mcp/ResolveMcpIdentity"
import type { AuthorizeMcpTool } from "@/SecuritySystem/applications/mcp/AuthorizeMcpTool"
import {
  McpPurchasePreparation,
  purchaseOperationStatus,
} from "@/SecuritySystem/infrastructure/mcp/McpPurchasePreparation"
import { createMcpPurchaseTools } from "@/SecuritySystem/infrastructure/mcp/McpPurchaseTools"
import {
  MCP_PURCHASE_TOOL_POLICY,
  MCP_PURCHASE_RECORD_TOOL_POLICY,
} from "@/SecuritySystem/infrastructure/mcp/McpPurchaseToolPolicy"
import { McpToolRegistry } from "@/SecuritySystem/infrastructure/mcp/McpToolRegistry"

const reference = {
  userId: "actor",
  churchId: "church",
  clientId: "host",
  grantId: "synthetic-grant",
}
const selection = {
  availabilityAccountId: "cash",
  accountName: "Cash",
  accountType: AccountType.CASH,
  financialConceptId: "purchase",
  financialConceptName: "Purchase",
  costCenterId: "center",
  costCenterName: "Center",
  symbol: "R$",
  purchaseDate: new Date("2026-01-01"),
  total: 10,
  tax: 1,
  description: "Synthetic purchase",
  items: [{ name: "Synthetic item", quantity: 2, price: 5, total: 9 }],
}
const attachment = {
  file: {
    file_id: "synthetic",
    download_url: "https://receipt.example.invalid/synthetic",
  },
  signal: new AbortController().signal,
}

function fixture() {
  const operation = McpPurchaseOperation.create(
    reference,
    selection,
    new Date()
  )
  const data = operation.toPrimitives()
  let current = operation
  const one = mock(async (filter: Record<string, unknown>) =>
    Object.entries(filter).every(
      ([key, value]) =>
        current.toPrimitives()[key as keyof typeof data] === value
    )
      ? current
      : null
  )
  const identity = mock(async () => ({ ...reference, name: "Synthetic user" }))
  const authorize = mock(async () => {})
  const file = new File(
    [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])],
    "receipt.png",
    { type: "image/png" }
  )
  const download = mock(async () => file)
  const preparation = new McpPurchasePreparation(
    { one } as unknown as IMcpPurchaseOperationRepository,
    { execute: identity } as unknown as ResolveMcpIdentity,
    { authorizeHuman: authorize } as unknown as AuthorizeMcpTool,
    MCP_PURCHASE_TOOL_POLICY,
    { download }
  )
  return {
    data,
    operation,
    preparation,
    one,
    identity,
    authorize,
    file,
    download,
    set(v: McpPurchaseOperation) {
      current = v
    },
  }
}

describe("delegated paid purchase", () => {
  it("requires exact scope, binding and invoice before downloading", async () => {
    const f = fixture()
    const id = f.data.operationId
    for (const patch of [
      { userId: "other" },
      { churchId: "other" },
      { clientId: "other" },
      { grantId: "other" },
    ]) {
      await expect(
        f.preparation.confirmDelegated(
          { ...reference, ...patch },
          id,
          attachment
        )
      ).rejects.toThrow()
      expect(f.download).not.toHaveBeenCalled()
    }
    await expect(f.preparation.confirmDelegated(reference, id)).rejects.toThrow(
      "Original invoice is required"
    )
    expect(f.download).not.toHaveBeenCalled()
    f.authorize.mockRejectedValueOnce(new Error("Revoked"))
    await expect(
      f.preparation.confirmDelegated(reference, id, attachment)
    ).rejects.toThrow("Revoked")
    expect(f.download).not.toHaveBeenCalled()
    // Fresh record authorization inside confirm must reject a grant revoked
    // during the download before the existing upload or ledger path starts.
    f.authorize
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("Revoked after download"))
    await expect(
      f.preparation.confirmDelegated(reference, id, attachment)
    ).rejects.toThrow("Revoked after download")
    expect(f.download).toHaveBeenCalledTimes(1)
    expect(f.one).toHaveBeenLastCalledWith({ operationId: id, ...reference })
    expect(f.authorize).toHaveBeenLastCalledWith(
      expect.objectContaining(reference),
      reference,
      MCP_PURCHASE_RECORD_TOOL_POLICY
    )
  })
  it("uses the original confirmation flow and resumption without downloading a second invoice", async () => {
    const f = fixture()
    const id = f.data.operationId
    const claimed = McpPurchaseOperation.fromPrimitives({
      ...f.data,
      status: McpPurchaseOperationStatus.CONFIRMING,
      invoice: "synthetic-storage-key",
    })
    const confirmed = McpPurchaseOperation.fromPrimitives({
      ...f.data,
      status: McpPurchaseOperationStatus.CONFIRMED,
      receipt: {
        purchaseId: "synthetic-purchase",
        invoice: "synthetic-storage-key",
        confirmedAt: new Date(),
      },
    })
    const confirm = spyOn(f.preparation, "confirm").mockResolvedValue(
      purchaseOperationStatus(confirmed)
    )
    try {
      const first = await f.preparation.confirmDelegated(
        reference,
        id,
        attachment
      )
      expect(confirm).toHaveBeenCalledWith(
        reference.userId,
        id,
        f.file,
        reference
      )
      expect(first.status).toBe("CONFIRMED")
      f.set(claimed)
      await f.preparation.confirmDelegated(reference, id, attachment)
      expect(confirm).toHaveBeenLastCalledWith(
        reference.userId,
        id,
        undefined,
        reference
      )
      expect(f.download).toHaveBeenCalledTimes(1)
      f.set(confirmed)
      expect(
        await f.preparation.confirmDelegated(reference, id, attachment)
      ).toEqual(first)
      expect(f.download).toHaveBeenCalledTimes(1)
      expect(confirm).toHaveBeenCalledTimes(2)
      expect(first.receipt).not.toHaveProperty("invoice")
      await expect(
        f.preparation.confirmDelegated(
          { ...reference, grantId: "new-grant" },
          id
        )
      ).rejects.toThrow()
      f.set(
        McpPurchaseOperation.fromPrimitives({
          ...f.data,
          status: McpPurchaseOperationStatus.PENDING,
          expiresAt: new Date(0),
        })
      )
      expect(
        (await f.preparation.confirmDelegated(reference, id, attachment)).status
      ).toBe("EXPIRED")
      f.set(
        McpPurchaseOperation.fromPrimitives({
          ...f.data,
          status: McpPurchaseOperationStatus.CANCELLED,
        })
      )
      expect(
        (await f.preparation.confirmDelegated(reference, id, attachment)).status
      ).toBe("CANCELLED")
      expect(f.download).toHaveBeenCalledTimes(1)
    } finally {
      confirm.mockRestore()
    }
  })
  for (const version of ["2025-11-25", "2026-07-28"]) {
    it(
      "advertises exactly the optional file object and persisted summary in MCP " +
        version,
      async () => {
        const f = fixture()
        const confirm = mock(async () => purchaseOperationStatus(f.operation))
        const catalog = createMcpPurchaseTools(
          {
            prepare: async () => f.operation,
            status: async () => purchaseOperationStatus(f.operation),
            confirmDelegated: confirm,
          },
          new URL("https://gloria.example.test/purchase-confirmation"),
          true
        )
        expect(catalog.at(-1)?.requirement).toEqual(
          MCP_PURCHASE_RECORD_TOOL_POLICY
        )
        expect(
          () => new McpToolRegistry(catalog, [MCP_PURCHASE_TOOL_POLICY.scope])
        ).toThrow()
        const handler = createMcpHandler(
          () => {
            const server = new McpServer({
              name: "synthetic-purchase",
              version: "1.0.0",
            })
            for (const tool of catalog)
              tool.register(
                server,
                {
                  token: "test",
                  clientId: reference.clientId,
                  scopes: [tool.requirement.scope],
                },
                async () => reference,
                async (work) => work(),
                () => {}
              )
            return server
          },
          { legacy: "stateless" }
        )
        const server = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch: (request) => handler.fetch(request),
        })
        const client = new Client(
          { name: "synthetic-client", version: "1.0.0" },
          {
            supportedProtocolVersions: [version],
            versionNegotiation: {
              mode: version === "2026-07-28" ? { pin: version } : "legacy",
            },
          }
        )
        try {
          await client.connect(
            new StreamableHTTPClientTransport(
              new URL(`http://127.0.0.1:${server.port}/mcp`)
            )
          )
          const { tools } = await client.listTools()
          const tool = tools.find((t) => t.name === "confirm_purchase")!
          expect(tool._meta?.["openai/fileParams"]).toEqual(["file"])
          expect(tool.annotations).toEqual({
            readOnlyHint: false,
            destructiveHint: true,
            openWorldHint: false,
            idempotentHint: true,
          })
          const schema = tool.inputSchema as any
          expect(schema.required).toEqual(["operationId"])
          expect(schema.properties.file.required.sort()).toEqual([
            "download_url",
            "file_id",
          ])
          expect(Object.keys(schema.properties.file.properties).sort()).toEqual(
            ["download_url", "file_id", "file_name", "mime_type"]
          )
          expect(
            tools.find((t) => t.name === "prepare_purchase")?._meta?.[
              "openai/fileParams"
            ]
          ).toBeUndefined()
          const result = await client.callTool({
            name: "prepare_purchase",
            arguments: {
              availabilityAccountId: "cash",
              financialConceptId: "purchase",
              costCenterId: "center",
              symbol: "R$",
              purchaseDate: "2026-01-01",
              total: 10,
              tax: 1,
              description: selection.description,
              items: selection.items,
            },
          })
          expect(result.isError).not.toBe(true)
          expect(result.structuredContent?.description).toBe(
            selection.description
          )
          expect(result.structuredContent?.items).toEqual(selection.items)
          const confirmed = await client.callTool({
            name: "confirm_purchase",
            arguments: {
              operationId: f.data.operationId,
              file: attachment.file,
            },
          })
          expect(confirmed.isError).not.toBe(true)
          expect(confirm).toHaveBeenCalledWith(
            reference,
            f.data.operationId,
            expect.objectContaining({ file: attachment.file })
          )
        } finally {
          await client.close()
          await handler.close()
          await server.stop(true)
        }
      }
    )
  }
})
