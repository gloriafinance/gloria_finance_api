import { interactionPage } from "@/SecuritySystem/infrastructure/mcp/McpInteractionPage"
import { MCP_INCOME_TOOL_POLICY } from "@/SecuritySystem/infrastructure/mcp/McpIncomeToolPolicy"
import { describe, expect, it } from "bun:test"
import { purchasePrepareInput } from "@/SecuritySystem/infrastructure/mcp/McpPurchaseTools"
import { createMcpPurchaseTools } from "@/SecuritySystem/infrastructure/mcp/McpPurchaseTools"
import { MCP_PURCHASE_TOOL_POLICY } from "@/SecuritySystem/infrastructure/mcp/McpPurchaseToolPolicy"
import {
  McpPurchaseOperation,
  McpPurchaseOperationStatus,
} from "@/SecuritySystem/domain/McpPurchaseOperation"
import { AccountType } from "@/FinanceConfig/domain"
import { purchaseConfirmationPage } from "@/SecuritySystem/infrastructure/mcp/McpPurchaseConfirmationPage"
import { purchaseOperationStatus } from "@/SecuritySystem/infrastructure/mcp/McpPurchasePreparation"

const args = {
  availabilityAccountId: "account",
  financialConceptId: "concept",
  costCenterId: "center",
  symbol: "R$",
  purchaseDate: "2026-12-01",
  total: 10,
  tax: 1,
  description: "Purchase",
  items: [{ name: "item", quantity: 2, price: 5, total: 9 }],
}

describe("MCP paid purchase", () => {
  it("does not accept credit, forged attachments, identity or invalid document fields", () => {
    expect(purchasePrepareInput.parse(args)).toEqual(args)
    for (const extra of [
      { paymentType: "credit" },
      { invoice: "https://evil.test/f.pdf" },
      { sessionId: "abc" },
      { supplierId: "supplier" },
      { churchId: "foreign" },
      { total: 0 },
      { tax: -1 },
      { items: [] },
      { items: [{ name: "item", quantity: 0, price: 1 }] },
      { purchaseDate: "2026-02-30" },
    ])
      expect(
        purchasePrepareInput.safeParse({ ...args, ...extra }).success
      ).toBe(false)
    expect(
      purchasePrepareInput.parse({
        ...args,
        items: [{ name: "item", quantity: 2, price: 5 }],
      }).items[0]
    ).not.toHaveProperty("total")
  })
  it("registers only draft tools and uses existing purchase permission", () => {
    const catalog = createMcpPurchaseTools(
      {
        prepare: async () => {
          throw new Error("Not invoked")
        },
        status: async () => {
          throw new Error("Not invoked")
        },
        confirmDelegated: async () => {
          throw new Error("Not invoked")
        },
      },
      new URL("https://example.test/purchase-confirmation")
    )
    expect(catalog.map((t) => t.name)).toEqual([
      "list_purchase_options",
      "prepare_purchase",
      "get_purchase_operation_status",
    ])
    expect(
      catalog.every(
        (t) =>
          t.requirement === MCP_PURCHASE_TOOL_POLICY ||
          t.requirement.scope === MCP_PURCHASE_TOOL_POLICY.scope
      )
    ).toBe(true)
    expect(MCP_PURCHASE_TOOL_POLICY.permissionsAnyOf).toEqual([
      "purchases:manage",
    ])
  })
  it("shows escaped details with original supported invoice required, no receipt before confirmation", async () => {
    const operation = McpPurchaseOperation.create(
      {
        churchId: "church",
        userId: "user",
        clientId: "client",
        grantId: "grant",
      },
      {
        ...args,
        purchaseDate: new Date(args.purchaseDate),
        accountType: AccountType.CASH,
        accountName: "Cash",
        financialConceptName: "Concept",
        costCenterName: "Center",
      },
      new Date()
    )
    const status = purchaseOperationStatus(operation)
    expect(status.status).toBe(McpPurchaseOperationStatus.PENDING)
    expect(status.receipt).toBeUndefined()
    const page = purchaseConfirmationPage(
      {
        ...status,
        total: 10,
        tax: 1,
        symbol: "R$",
        accountName: "Cash",
        accountType: AccountType.CASH,
        financialConceptName: "Concept",
        costCenterName: "Center",
        purchaseDate: args.purchaseDate,
        description: "<script>attack()</script>",
        items: args.items,
      },
      "es",
      "/purchase-confirmation",
      "/connections/login",
      status.operationId
    )
    const html = await page.text()
    expect(html).toContain(
      'type="file" accept=".pdf,.jpg,.jpeg,.png,.webp" required'
    )
    expect(html).toContain("&lt;script&gt;")
    expect(html).toContain(
      "Selecciona de nuevo una factura PDF, JPG, PNG o WebP válida de hasta 10 MiB."
    )
    expect(html).toContain("[400, 413, 415].includes(response.status)")
    expect(html).toContain(
      "busy = false; sync(); show(form.dataset.invalidInvoice)"
    )
    expect(html).not.toContain("<script>attack()")
  })
  it("describes both preparation capabilities and personal confirmation in combined consent", async () => {
    const page = interactionPage(
      {
        kind: "consent",
        clientName: "Agent",
        churchName: "Church",
        scopes: [MCP_INCOME_TOOL_POLICY.scope, MCP_PURCHASE_TOOL_POLICY.scope],
      },
      "es",
      "/oauth",
      "/consent"
    )
    const html = await page.text()
    expect(page.status).toBe(200)
    expect(html).toContain("Autorizar acceso y preparaciones")
    expect(html).toContain("Preparar compras pagadas")
    expect(html).toContain("Preparar ingresos en efectivo")
    expect(html).toContain(
      "La confirmación personal en Gloria Finance es obligatoria"
    )
    expect(html).not.toContain(
      "Ninguno de estos permisos permite crear ni cambiar registros."
    )
  })
})
