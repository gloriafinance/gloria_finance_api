import { describe, expect, it, jest } from "bun:test"
import { AccountType, ConceptType } from "@/FinanceConfig/domain"
import { FinancialRecordStatus, FinancialRecordType } from "@/Financial/domain"
import {
  TelegramExpenseRegistration,
  type TelegramExpenseRegistrationDependencies,
} from "@/package/chatbot/services/TelegramExpenseRegistration"
import type { GloriaAssistanceExpenseResponse } from "@/package/chatbot/services/GloriaAssistance.client"

const response = (
  overrides: Partial<GloriaAssistanceExpenseResponse> = {}
): GloriaAssistanceExpenseResponse => ({
  requestId: "assistance-1",
  operationType: "EXPENSE",
  status: "VALID",
  expense: {
    date: "2026-10-03",
    currency: "BRL",
    amount: "85.92",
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
    getAvailabilityAccountId: () => "account-1",
    getType: () => AccountType.CASH,
    getSymbol: () => symbol,
    getAccountName: () => "Cash",
    toPrimitives: () => ({ active: true }),
  }
  const concept = {
    getChurchId: () => "church-1",
    getFinancialConceptId: () => "concept-1",
    getType: () => ConceptType.OUTGO,
    isDisable: () => false,
    getName: () => "Office expense",
  }
  const costCenter = {
    getChurchId: () => "church-1",
    getCostCenterId: () => "cost-1",
    getCostCenterName: () => "Administration",
    toPrimitives: () => ({ active: true }),
  }
  const financialRecord = {
    matchesRequest: () => true,
    isSettled: () => true,
    getVoucher: () => "voucher-current",
    getFinancialConcept: () => concept,
    getCostCenter: () => ({ name: "Administration" }),
    getAvailabilityAccount: () => ({
      accountName: "Cash",
      symbol,
    }),
  }
  const store = jest.fn(async () => "voucher-current")
  const deleteFile = jest.fn(async () => undefined)
  const execute = jest.fn(async () => financialRecord as never)
  const deps: TelegramExpenseRegistrationDependencies = {
    access: { can: jest.fn(async () => true) },
    users: { findByUserId: jest.fn(async () => user as never) },
    accounts: { one: jest.fn(async () => account as never) },
    configuration: {
      findCostCenterByCostCenterId: jest.fn(async () => costCenter as never),
    },
    concepts: { one: jest.fn(async () => concept as never) },
    financialRecords: { one: jest.fn(async () => null) },
    financialMonth: { validate: jest.fn(async () => undefined) },
    receiptStorage: { store },
    createFinancialRecord: { execute },
    storage: { deleteFile },
  }
  const service = new TelegramExpenseRegistration(deps)
  const input = {
    churchId: "church-1",
    userId: "user-1",
    chatId: "chat-1",
    telegramUserId: "telegram-1",
    sessionId: "session-1",
    action: "EXPENSE" as const,
    description: "Office supplies",
    costCenterId: "cost-1",
    availabilityAccountId: "account-1",
    attachments: [{ fileId: "file-1", mimeType: "image/jpeg", messageId: 1 }],
    response: response(),
    requestedFinancialConcepts: [
      { financialConceptId: "concept-1", name: "Office expense" },
    ],
  }
  return {
    service,
    deps,
    input,
    store,
    deleteFile,
    execute,
    financialRecord,
    concept,
    costCenter,
    account,
  }
}

describe("TelegramExpenseRegistration", () => {
  it("builds an OUTGO financial request with one receipt and no currency conversion", async () => {
    const f = fixture("Bs")

    await f.service.execute(f.input)

    expect(f.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 85.92,
        date: new Date("2026-10-03T00:00:00.000Z"),
        financialRecordType: FinancialRecordType.OUTGO,
        source: "AUTO",
        status: FinancialRecordStatus.RECONCILED,
        voucher: "voucher-current",
        reference: {
          type: "TELEGRAM_EXPENSE",
          entityId: expect.stringMatching(/^urn:financialRecord:/),
        },
      })
    )
    expect(f.store).toHaveBeenCalledWith(f.input.attachments)
    expect(f.deps.financialMonth.validate).toHaveBeenCalledWith({
      churchId: "church-1",
      month: 10,
      year: 2026,
    })
  })

  it("uses the availability account symbol without comparing or converting the document currency", async () => {
    const f = fixture("Bs")
    f.input.response = response({
      expense: {
        date: "2026-10-03",
        currency: "USD",
        amount: "85.92",
      },
    })

    const result = await f.service.execute(f.input)

    expect(result.currencySymbol).toBe("Bs")
    expect(f.execute).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 85.92 })
    )
  })

  it("accepts a selected concept for UNDEFINED and ERROR classifications", async () => {
    for (const status of ["UNDEFINED", "ERROR"] as const) {
      const f = fixture()
      f.input.response = response({
        financialConcept: { financialConceptId: null, status },
      })
      f.input.selectedFinancialConceptId = "concept-1"

      await f.service.execute(f.input)

      expect(f.execute).toHaveBeenCalledTimes(1)
    }
  })

  it("rejects INVALID and NOT_EVALUATED extraction states before side effects", async () => {
    const cases = [
      {
        response: response({
          status: "INVALID",
          expense: null,
          issues: [
            { code: "INVALID", field: "/expense/amount", message: "bad" },
          ],
          financialConcept: {
            financialConceptId: null,
            status: "NOT_EVALUATED",
          },
        }),
        category: "document",
      },
      {
        response: response({
          financialConcept: {
            financialConceptId: null,
            status: "NOT_EVALUATED",
          },
        }),
        category: "document",
      },
    ] as const
    for (const testCase of cases) {
      const f = fixture()
      f.input.response = testCase.response

      await expect(f.service.execute(f.input)).rejects.toMatchObject({
        category: testCase.category,
      })
      expect(f.store).not.toHaveBeenCalled()
      expect(f.execute).not.toHaveBeenCalled()
    }
  })

  it("requires a valid date and a positive finite decimal amount", async () => {
    for (const expense of [
      { date: "2026-02-30", currency: "BRL", amount: "1.00" },
      { date: "2026-10-03", currency: "BRL", amount: "0" },
      { date: "2026-10-03", currency: "BRL", amount: "1e3" },
    ]) {
      const f = fixture()
      f.input.response = response({ expense })

      await expect(f.service.execute(f.input)).rejects.toMatchObject({
        category: "document",
      })
      expect(f.store).not.toHaveBeenCalled()
    }
  })

  it("accepts a 64-character decimal and rejects a 65-character amount", async () => {
    const accepted = fixture()
    accepted.input.response = response({
      expense: {
        date: "2026-10-03",
        currency: "BRL",
        amount: `1.${"0".repeat(62)}`,
      },
    })
    await accepted.service.execute(accepted.input)
    expect(accepted.execute).toHaveBeenCalledTimes(1)

    const rejected = fixture()
    rejected.input.response = response({
      expense: {
        date: "2026-10-03",
        currency: "BRL",
        amount: `1.${"0".repeat(63)}`,
      },
    })
    await expect(
      rejected.service.execute(rejected.input)
    ).rejects.toMatchObject({ category: "document" })
  })

  it("rejects more than one image before downloading or recording", async () => {
    const f = fixture()
    f.input.attachments = [
      ...f.input.attachments,
      { fileId: "file-2", mimeType: "image/jpeg", messageId: 2 },
    ]

    await expect(f.service.execute(f.input)).rejects.toMatchObject({
      category: "document",
    })
    expect(f.store).not.toHaveBeenCalled()
    expect(f.execute).not.toHaveBeenCalled()
  })

  it("recovers an equivalent settled record without catalogs, period validation, or a new voucher", async () => {
    const f = fixture()
    const existing = {
      getChurchId: () => "church-1",
      matchesRequest: jest.fn(() => true),
      isSettled: () => true,
      getVoucher: () => "voucher-existing",
      getFinancialRecordId: () => "urn:financialRecord:existing",
      getFinancialConcept: () => f.concept,
      getCostCenter: () => ({ name: "Administration" }),
      getAvailabilityAccount: () => ({ accountName: "Cash", symbol: "R$" }),
    }
    f.deps.financialRecords.one = jest.fn(async () => existing as never)

    const result = await f.service.execute(f.input)

    expect(result.financialRecord).toBe(existing)
    expect(f.store).not.toHaveBeenCalled()
    expect(f.execute).not.toHaveBeenCalled()
    expect(f.deps.concepts.one).not.toHaveBeenCalled()
    expect(f.deps.financialMonth.validate).not.toHaveBeenCalled()
  })

  it("rejects an existing record with different essential data", async () => {
    const f = fixture()
    f.deps.financialRecords.one = jest.fn(
      async () =>
        ({
          getChurchId: () => "church-1",
          matchesRequest: jest.fn(() => false),
        }) as never
    )

    await expect(f.service.execute(f.input)).rejects.toMatchObject({
      category: "conflict",
    })
    expect(f.store).not.toHaveBeenCalled()
  })

  it("rejects pending and void records as already-registered expenses", async () => {
    for (const status of ["PENDING", "VOID"] as const) {
      const f = fixture()
      f.deps.financialRecords.one = jest.fn(
        async () =>
          ({
            getChurchId: () => "church-1",
            matchesRequest: jest.fn(() => true),
            isSettled: () => false,
            getStatus: () => status,
            getVoucher: () => "voucher-existing",
          }) as never
      )

      await expect(f.service.execute(f.input)).rejects.toMatchObject({
        category: "conflict",
      })
      expect(f.store).not.toHaveBeenCalled()
    }
  })

  it("rejects a Telegram user without the financial-record permission", async () => {
    const f = fixture()
    f.deps.access.can = jest.fn(async () => false)

    await expect(f.service.execute(f.input)).rejects.toMatchObject({
      category: "authorization",
    })
    expect(f.deps.users.findByUserId).not.toHaveBeenCalled()
    expect(f.store).not.toHaveBeenCalled()
  })

  it("does not return an identity belonging to another church", async () => {
    const f = fixture()
    f.deps.financialRecords.one = jest.fn(
      async () =>
        ({
          getChurchId: () => "church-2",
        }) as never
    )

    await expect(f.service.execute(f.input)).rejects.toMatchObject({
      category: "conflict",
    })
  })

  it("removes a losing voucher when the idempotent core returns the committed winner", async () => {
    const f = fixture()
    f.execute.mockResolvedValueOnce({
      ...f.financialRecord,
      getVoucher: () => "voucher-winner",
    } as never)

    await f.service.execute(f.input)

    expect(f.deleteFile).toHaveBeenCalledWith("voucher-current")
  })

  it("does not return a concurrent PENDING or VOID winner and never deletes its persisted voucher", async () => {
    for (const status of ["PENDING", "VOID"] as const) {
      const f = fixture()
      f.execute.mockResolvedValueOnce({
        ...f.financialRecord,
        isSettled: () => false,
        getVoucher: () => "voucher-current",
        getStatus: () => status,
      } as never)

      await expect(f.service.execute(f.input)).rejects.toMatchObject({
        category: "conflict",
      })
      expect(f.deleteFile).not.toHaveBeenCalled()
    }
  })
})
