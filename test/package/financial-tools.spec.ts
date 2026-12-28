import { describe, expect, it, jest } from "bun:test"
import { AccountType, ConceptType } from "@/FinanceConfig/domain"
import { FinancialTools } from "@/package/chatbot/services/chatbot/FinancialTools"

describe("FinancialTools", () => {
  it("loads the active INCOME catalog and preserves its identifiers", async () => {
    const search = jest.fn(async () => [
      {
        getFinancialConceptId: () => "income::concept-01",
        getName: () => "Ofertas de culto",
        getDescription: () => "Ingresos del culto",
      },
      {
        getFinancialConceptId: () => "income::concept-02",
        getName: () => "Diezmos",
        getDescription: () => undefined,
      },
    ])
    const tools = new FinancialTools(
      {} as never,
      {} as never,
      { search } as never,
      { all: jest.fn(async () => []) } as never
    )

    await expect(
      tools.list("church-1", "INCOME", "FINANCIAL_CONCEPT")
    ).resolves.toEqual([
      {
        id: "income::concept-01",
        label: "Ofertas de culto",
        description: "Ingresos del culto",
      },
      {
        id: "income::concept-02",
        label: "Diezmos",
      },
    ])
    expect(search).toHaveBeenCalledWith({
      churchId: "church-1",
      active: true,
      type: ConceptType.INCOME,
    })
  })
  it("includes provider-connected BANK and WALLET accounts in INCOME catalogs", async () => {
    const account = (id: string, type: AccountType, source: unknown) => ({
      getChurchId: () => "church-1",
      getAvailabilityAccountId: () => id,
      getAccountName: () => id,
      getSymbol: () => "R$",
      getType: () => type,
      getSource: () => source,
      toPrimitives: () => ({ active: true }),
    })
    const accounts = [
      account("bank-ok", AccountType.BANK, { bankId: "bank-1" }),
      account("bank-asaas", AccountType.BANK, { bankId: "bank-2" }),
      account("bank-missing", AccountType.BANK, {}),
      account("bank-empty", AccountType.BANK, { bankId: "" }),
      account("bank-blank", AccountType.BANK, { bankId: "   " }),
      account("bank-number", AccountType.BANK, { bankId: 42 }),
      account("bank-object", AccountType.BANK, { bankId: { id: "bank-1" } }),
      account("bank-no-source", AccountType.BANK, undefined),
      account("cash", AccountType.CASH, undefined),
      account("wallet", AccountType.WALLET, {}),
      account("wallet-asaas", AccountType.WALLET, { bankId: "bank-2" }),
      account("investment", AccountType.INVESTMENT, { bankId: "bank-2" }),
    ]
    const banks = [
      {
        getBankId: () => "bank-1",
        getChurchId: () => "church-1",
        isActive: () => true,
        isConnectedProvider: () => false,
      },
      {
        getBankId: () => "bank-2",
        getChurchId: () => "church-1",
        isActive: () => true,
        isConnectedProvider: () => true,
      },
    ]
    const tools = new FinancialTools(
      {} as never,
      { many: jest.fn(async () => accounts) } as never,
      {} as never,
      { all: jest.fn(async () => banks) } as never
    )

    await expect(
      tools.list("church-1", "INCOME", "AVAILABILITY_ACCOUNT")
    ).resolves.toEqual([
      {
        id: "bank-ok",
        label: "bank-ok (R$)",
        incomeMode: "BANK",
      },
      {
        id: "bank-asaas",
        label: "bank-asaas (R$)",
        incomeMode: "BANK",
      },
      {
        id: "cash",
        label: "cash (R$)",
        incomeMode: "CASH",
      },
      {
        id: "wallet",
        label: "wallet (R$)",
        incomeMode: "BANK",
      },
      {
        id: "wallet-asaas",
        label: "wallet-asaas (R$)",
        incomeMode: "BANK",
      },
    ])

    await expect(
      tools.list("church-1", "PURCHASE", "AVAILABILITY_ACCOUNT")
    ).resolves.toEqual(
      accounts
        .filter((item) => item.getType() !== AccountType.INVESTMENT)
        .map((item) => ({
          id: item.getAvailabilityAccountId(),
          label: item.getAccountName() + " (R$)",
        }))
    )
  })
})
