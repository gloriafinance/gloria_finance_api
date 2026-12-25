import { describe, expect, it, jest } from "bun:test"
import { ConceptType } from "@/FinanceConfig/domain"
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
      { search } as never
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
})
