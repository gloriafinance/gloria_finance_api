import {
  MCP_PURCHASE_TOOL_POLICY,
  MCP_PURCHASE_RECORD_TOOL_POLICY,
} from "@/SecuritySystem/infrastructure/mcp/McpPurchaseToolPolicy"
import { describe, expect, it } from "bun:test"
import { interactionPage } from "@/SecuritySystem/infrastructure/mcp/McpInteractionPage"
import {
  MCP_INCOME_TOOL_POLICY,
  MCP_INCOME_RECORD_TOOL_POLICY,
  MCP_INCOME_BANK_TOOL_POLICY,
} from "@/SecuritySystem/infrastructure/mcp/McpIncomeToolPolicy"
import { MCP_EXPENSE_RECORD_TOOL_POLICY } from "@/SecuritySystem/infrastructure/mcp/McpExpenseRecordToolPolicy"
import { MCP_EXPENSE_TOOL_POLICY } from "@/SecuritySystem/infrastructure/mcp/McpExpenseToolPolicy"

describe("MCP combined income and expense consent", () => {
  it.each([
    [
      "pt-BR",
      "Autorizar acesso e preparação de receitas e despesas",
      "Preparar receitas ou despesas não registra dinheiro",
      "A confirmação pessoal",
    ],
    [
      "es",
      "Autorizar acceso y preparación de ingresos y gastos",
      "Preparar ingresos o gastos no registra dinero",
      "La confirmación personal",
    ],
    [
      "en",
      "Authorize access and income and expense preparation",
      "Preparing income or expenses does not record money",
      "Personal confirmation",
    ],
  ])(
    "discloses both requested preparations in %s",
    async (language, title, note, confirmation) => {
      const response = interactionPage(
        {
          kind: "consent",
          clientName: "Synthetic host",
          churchName: "Synthetic church",
          scopes: [MCP_INCOME_TOOL_POLICY.scope, MCP_EXPENSE_TOOL_POLICY.scope],
        },
        language,
        "/oauth",
        "/consent"
      )
      expect(response.status).toBe(200)
      const html = await response.text()
      expect(html).toContain("<h1>" + title + "</h1>")
      expect(html).toContain(note)
      expect(html).toContain(confirmation)
      for (const scope of [
        MCP_INCOME_TOOL_POLICY.scope,
        MCP_EXPENSE_TOOL_POLICY.scope,
      ])
        expect(html).toContain('name="scope" value="' + scope + '"')
    }
  )
})

describe("MCP delegated expense consent", () => {
  it.each([
    [
      "pt-BR",
      "Registrar despesas já pagas (delegado)",
      "alterando os registros financeiros e saldos",
      "não pode verificar",
    ],
    [
      "es",
      "Registrar gastos ya pagados (delegado)",
      "cambiando registros financieros y saldos",
      "no puede verificar",
    ],
    [
      "en",
      "Record already-paid expenses (delegated)",
      "changing financial records and balances",
      "cannot verify",
    ],
  ])("explains delegation in %s", async (language, label, effects, proof) => {
    const response = interactionPage(
      {
        kind: "consent",
        clientName: "Synthetic",
        churchName: "Synthetic church",
        scopes: [
          MCP_EXPENSE_TOOL_POLICY.scope,
          MCP_EXPENSE_RECORD_TOOL_POLICY.scope,
        ],
      },
      language,
      "/oauth",
      "/consent"
    )
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain(label)
    expect(html).toContain(effects)
    expect(html).toContain(proof)
    expect(html).toContain('name="scope" value="mcp:expense:record"')
  })
})

describe("MCP delegated income consent", () => {
  it.each([
    [
      "pt-BR",
      "Registrar receitas em caixa já recebidas (delegado)",
      "aumentando saldos",
      "não pode verificar",
      "Autorizar registro delegado de receitas e despesas",
    ],
    [
      "es",
      "Registrar ingresos en efectivo ya recibidos (delegado)",
      "aumentando saldos",
      "no puede verificar",
      "Autorizar registro delegado de ingresos y gastos",
    ],
    [
      "en",
      "Record already-received cash income (delegated)",
      "increasing balances",
      "cannot verify",
      "Authorize delegated income and expense recording",
    ],
  ])(
    "explains separate and combined delegation in %s",
    async (language, label, effects, proof, combined) => {
      for (const expenseScopes of [
        [],
        [MCP_EXPENSE_TOOL_POLICY.scope, MCP_EXPENSE_RECORD_TOOL_POLICY.scope],
      ]) {
        const response = interactionPage(
          {
            kind: "consent",
            clientName: "Synthetic",
            churchName: "Synthetic church",
            scopes: [
              MCP_INCOME_TOOL_POLICY.scope,
              MCP_INCOME_RECORD_TOOL_POLICY.scope,
              ...expenseScopes,
            ],
          },
          language,
          "/oauth",
          "/consent"
        )
        expect(response.status).toBe(200)
        const html = await response.text()
        expect(html).toContain(label)
        expect(html).toContain(effects)
        expect(html).toContain(proof)
        expect(html).toContain('name="scope" value="mcp:income:record"')
        if (expenseScopes.length)
          expect(html).toContain("<h1>" + combined + "</h1>")
      }
    }
  )
})

describe("MCP delegated purchase consent", () => {
  it.each([
    [
      "pt-BR",
      "Registrar compras já pagas (delegado)",
      "factura original",
      "não pode verificar",
    ],
    [
      "es",
      "Registrar compras ya pagadas (delegado)",
      "factura original",
      "no puede verificar",
    ],
    [
      "en",
      "Record already-paid purchases (delegated)",
      "original invoice",
      "cannot verify",
    ],
  ])(
    "explains purchase recording alongside other scopes in %s",
    async (language, label, invoice, proof) => {
      for (const others of [
        [],
        [
          MCP_INCOME_TOOL_POLICY.scope,
          MCP_INCOME_RECORD_TOOL_POLICY.scope,
          MCP_EXPENSE_TOOL_POLICY.scope,
          MCP_EXPENSE_RECORD_TOOL_POLICY.scope,
        ],
      ]) {
        const response = interactionPage(
          {
            kind: "consent",
            clientName: "Synthetic",
            churchName: "Synthetic church",
            scopes: [
              MCP_PURCHASE_TOOL_POLICY.scope,
              MCP_PURCHASE_RECORD_TOOL_POLICY.scope,
              ...others,
            ],
          },
          language,
          "/oauth",
          "/consent"
        )
        expect(response.status).toBe(200)
        const html = await response.text()
        expect(html).toContain(label)
        expect(html).toContain(invoice)
        expect(html).toContain(proof)
        expect(html).toContain('name="scope" value="mcp:purchase:record"')
      }
    }
  )
})

describe("MCP manual bank income consent", () => {
  it.each([
    [
      "pt-BR",
      "Receitas recebidas em banco manual (delegado)",
      "comprovante original",
    ],
    [
      "es",
      "Ingresos recibidos en banco manual (delegado)",
      "comprobante original",
    ],
    [
      "en",
      "Received income in manual bank accounts (delegated)",
      "original receipt",
    ],
  ])(
    "discloses distinct bank scope in %s",
    async (language, label, receipt) => {
      const response = interactionPage(
        {
          kind: "consent",
          clientName: "Synthetic client",
          churchName: "Synthetic church",
          scopes: [
            MCP_INCOME_TOOL_POLICY.scope,
            MCP_INCOME_RECORD_TOOL_POLICY.scope,
            MCP_INCOME_BANK_TOOL_POLICY.scope,
          ],
        },
        language,
        "/oauth",
        "/consent"
      )
      const html = await response.text()
      expect(html).toContain('name="scope" value="mcp:income:bank"')
      expect(html).toContain(label)
      expect(html).toContain(receipt)
    }
  )
})
