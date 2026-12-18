import { describe, expect, it, jest } from "bun:test"
import { AccountType, ConceptType } from "@/FinanceConfig/domain"
import { PurchaseOperationConflict } from "@/Purchases/domain"
import {
  TelegramPurchaseRegistration,
  type TelegramPurchaseRegistrationDependencies,
} from "@/package/chatbot/services/TelegramPurchaseRegistration"
import type { GloriaAssistanceResponse } from "@/package/chatbot/services/GloriaAssistance.client"

const response = (
  overrides: Partial<GloriaAssistanceResponse> = {}
): GloriaAssistanceResponse => ({
  requestId: "assistance-1",
  operationType: "PURCHASE",
  status: "VALID",
  purchase: {
    purchaseDate: "2026-10-03",
    currency: "BRL",
    total: "85.92",
    tax: "7.50",
    items: [
      {
        name: "Product",
        quantity: "48",
        price: "1.89",
        total: "85.92",
      },
    ],
  },
  issues: [],
  financialConcept: {
    financialConceptId: "concept-1",
    status: "MATCHED",
  },
  ...overrides,
})

function fixture(symbol = "R$") {
  const user = {
    isActive: true,
    hasTelegramBotConnected: () => true,
    getChurchId: () => "church-1",
    getTelegramId: () => "telegram-1",
    getTelegramChatId: () => "chat-1",
    getName: () => "ERP User",
  }
  const account = {
    getChurchId: () => "church-1",
    getType: () => AccountType.CASH,
    getSymbol: () => symbol,
    getAccountName: () => "Cash",
    toPrimitives: () => ({ active: true }),
  }
  const concept = {
    getChurchId: () => "church-1",
    getType: () => ConceptType.PURCHASE,
    isDisable: () => false,
    getName: () => "Office purchase",
  }
  const costCenter = {
    getChurchId: () => "church-1",
    getCostCenterName: () => "Administration",
    toPrimitives: () => ({ active: true }),
  }
  const purchaseRepository = {
    one: jest.fn(async () => null),
  }
  const store = jest.fn(async () => "invoice-current")
  const deleteFile = jest.fn(async () => undefined)
  const execute = jest.fn(async () => ({}) as never)
  const deps: TelegramPurchaseRegistrationDependencies = {
    access: { can: jest.fn(async () => true) },
    users: { findByUserId: jest.fn(async () => user as never) },
    accounts: { one: jest.fn(async () => account as never) },
    configuration: {
      findCostCenterByCostCenterId: jest.fn(async () => costCenter as never),
    },
    concepts: { one: jest.fn(async () => concept as never) },
    purchases: purchaseRepository,
    financialMonth: { validate: jest.fn(async () => undefined) },
    receiptStorage: { store },
    recordPurchase: { execute },
    storage: { deleteFile },
  }
  const service = new TelegramPurchaseRegistration(deps)
  const input = {
    churchId: "church-1",
    userId: "user-1",
    chatId: "chat-1",
    telegramUserId: "telegram-1",
    sessionId: "session-1",
    action: "PURCHASE" as const,
    description: "Office supplies",
    costCenterId: "cost-1",
    availabilityAccountId: "account-1",
    attachments: [{ fileId: "file-1", mimeType: "image/jpeg", messageId: 1 }],
    response: response(),
    requestedFinancialConcepts: [
      { financialConceptId: "concept-1", name: "Office purchase" },
    ],
  }
  return {
    service,
    deps,
    input,
    store,
    deleteFile,
    execute,
    purchaseRepository,
  }
}

describe("TelegramPurchaseRegistration", () => {
  it("builds the ERP request with explicit decimal conversion and preserves item totals", async () => {
    const f = fixture()

    await f.service.execute(f.input)

    expect(f.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        createdBy: "ERP User",
        purchaseDate: new Date("2026-10-03T00:00:00.000Z"),
        total: 85.92,
        tax: 7.5,
        items: [{ name: "Product", quantity: 48, price: 1.89, total: 85.92 }],
        invoice: "invoice-current",
      })
    )
    expect(f.store).toHaveBeenCalledWith(f.input.attachments)
  })

  it("rejects non-matched extraction states before storing or recording", async () => {
    const f = fixture()
    f.input.response = response({
      financialConcept: { financialConceptId: null, status: "UNDEFINED" },
    })

    await expect(f.service.execute(f.input)).rejects.toMatchObject({
      category: "catalog",
    })
    expect(f.store).not.toHaveBeenCalled()
    expect(f.execute).not.toHaveBeenCalled()
  })

  it("uses the explicitly selected account symbol without validating document currency", async () => {
    for (const symbol of ["R$", "$", "Bs"]) {
      const f = fixture(symbol)
      f.input.response = response({
        purchase: { ...response().purchase!, currency: "USD" },
      })

      await f.service.execute(f.input)

      expect(f.execute).toHaveBeenCalledWith(
        expect.objectContaining({ invoice: "invoice-current" })
      )
    }
  })

  it("recovers an existing purchase after catalog deactivation and period closure", async () => {
    const f = fixture()
    f.purchaseRepository.one.mockResolvedValueOnce({
      getInvoiceFile: () => "invoice-existing",
    } as never)
    f.deps.financialMonth.validate = jest.fn(async () => {
      throw new Error("month closed")
    })
    f.deps.concepts.one = jest.fn(
      async () =>
        ({
          getChurchId: () => "church-1",
          getType: () => ConceptType.PURCHASE,
          isDisable: () => true,
          getName: () => "Office purchase",
        }) as never
    )
    f.deps.configuration.findCostCenterByCostCenterId = jest.fn(
      async () =>
        ({
          getChurchId: () => "church-1",
          getCostCenterName: () => "Administration",
          toPrimitives: () => ({ active: false }),
        }) as never
    )
    f.deps.accounts.one = jest.fn(
      async () =>
        ({
          getChurchId: () => "church-1",
          getType: () => AccountType.CASH,
          getSymbol: () => "R$",
          getAccountName: () => "Cash",
          toPrimitives: () => ({ active: false }),
        }) as never
    )

    await f.service.execute(f.input)

    expect(f.store).not.toHaveBeenCalled()
    expect(f.execute).toHaveBeenCalledWith(
      expect.objectContaining({ invoice: "invoice-existing" })
    )
  })

  it("reuses the existing invoice during a retry", async () => {
    const f = fixture()
    f.purchaseRepository.one.mockResolvedValueOnce({
      getInvoiceFile: () => "invoice-existing",
    } as never)

    await f.service.execute(f.input)

    expect(f.store).not.toHaveBeenCalled()
    expect(f.execute).toHaveBeenCalledWith(
      expect.objectContaining({ invoice: "invoice-existing" })
    )
  })

  it("validates the concurrent winner with its invoice and removes only the losing upload", async () => {
    const f = fixture()
    const winner = { getInvoiceFile: () => "invoice-winner" }
    f.purchaseRepository.one
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(winner as never)
    f.execute
      .mockRejectedValueOnce(new PurchaseOperationConflict())
      .mockResolvedValueOnce({} as never)

    await f.service.execute(f.input)

    expect(f.execute).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ invoice: "invoice-winner" })
    )
    expect(f.deleteFile).toHaveBeenCalledWith("invoice-current")
  })

  it("does not record a purchase when receipt storage fails", async () => {
    const f = fixture()
    f.store.mockRejectedValueOnce(new Error("storage unavailable"))

    await expect(f.service.execute(f.input)).rejects.toMatchObject({
      category: "technical",
      retryable: true,
    })
    expect(f.execute).not.toHaveBeenCalled()
  })
})
