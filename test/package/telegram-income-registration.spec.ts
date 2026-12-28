import { DomainException } from "@/Shared/domain"
import { describe, expect, it, jest } from "bun:test"
import { AccountType, ConceptType } from "@/FinanceConfig/domain"
import { FinancialRecordStatus, FinancialRecordType } from "@/Financial/domain"
import {
  TelegramIncomeRegistration,
  deterministicTelegramIncomeFinancialRecordId,
  type TelegramIncomeRegistrationInput,
  type TelegramIncomeRegistrationDependencies,
} from "@/package/chatbot/services/TelegramIncomeRegistration"
import type { GloriaAssistanceIncomeResponse } from "@/package/chatbot/services/GloriaAssistance.client"

const response = (
  overrides: Partial<GloriaAssistanceIncomeResponse> = {}
): GloriaAssistanceIncomeResponse => ({
  requestId: "assistance-1",
  operationType: "INCOME",
  status: "VALID",
  income: {
    date: "2026-10-03",
    amount: "85.92",
  },
  issues: [],
  financialConcept: {
    financialConceptId: "concept-1",
    status: "MATCHED",
  },
  ...overrides,
})

function fixture(type = AccountType.BANK) {
  const user = {
    isActive: true,
    getUserId: () => "user-1",
    hasTelegramBotConnected: () => true,
    getChurchId: () => "church-1",
    getTelegramId: () => "telegram-1",
    getTelegramChatId: () => "chat-1",
    getName: () => "ERP User",
  }
  const account = {
    getChurchId: () => "church-1",
    getAvailabilityAccountId: () => "account-1",
    getType: () => type,
    getSource: (): unknown => ({ bankId: "bank" }),
    getSymbol: () => "Bs",
    getAccountName: () => "Cash",
    toPrimitives: () => ({ active: true }),
  }
  const concept = {
    getChurchId: () => "church-1",
    getFinancialConceptId: () => "concept-1",
    getType: () => ConceptType.INCOME,
    isDisable: () => false,
    getName: () => "Office income",
  }
  const financialRecord = {
    getFinancialRecordId: () =>
      deterministicTelegramIncomeFinancialRecordId("church-1", "session-1"),
    getStatus: () => FinancialRecordStatus.RECONCILED,
    matchesRequest: () => true,
    isSettled: () => true,
    getVoucher: () =>
      type === AccountType.CASH ? undefined : "voucher-current",
    getFinancialConcept: () => concept,
    getCostCenter: () => undefined,
    getAvailabilityAccount: () => ({
      accountName: "Cash",
      symbol: "Bs",
      accountType: type,
    }),
  }
  const store = jest.fn(async () => "voucher-current")
  const deleteFile = jest.fn(async () => undefined)
  const bank = {
    getChurchId: () => "church-1",
    isActive: () => true,
    isConnectedProvider: () => false,
  }
  const execute = jest.fn(async () => financialRecord as never)
  const deps: TelegramIncomeRegistrationDependencies = {
    access: { can: jest.fn(async () => true) },
    users: { findByUserId: jest.fn(async () => user as never) },
    accounts: { one: jest.fn(async () => account as never) },
    banks: { one: jest.fn(async () => bank as never) },
    concepts: { one: jest.fn(async () => concept as never) },
    financialRecords: { one: jest.fn(async () => null) },
    financialMonth: { validate: jest.fn(async () => undefined) },
    receiptStorage: { store },
    createFinancialRecord: { execute },
    storage: { deleteFile },
  }
  const service = new TelegramIncomeRegistration(deps)
  const input: TelegramIncomeRegistrationInput = {
    churchId: "church-1",
    userId: "user-1",
    chatId: "chat-1",
    telegramUserId: "telegram-1",
    sessionId: "session-1",

    action: "INCOME",
    incomeMode: "BANK",
    timezone: "America/Caracas",
    description: "Oferta",
    availabilityAccountId: "account-1",
    attachments: [{ fileId: "file", messageId: 1, mimeType: "image/png" }],
    response: response(),
    requestedFinancialConcepts: [
      { financialConceptId: "concept-1", name: "Oferta" },
    ],
  }
  if (type === AccountType.CASH) {
    input.incomeMode = "CASH"
    input.attachments = []
    input.receivedDate = "2026-01-01"
    input.receivedAmount = "200.00"
    delete input.response.income
  }
  return {
    service,
    input,
    execute,
    store,
    deleteFile,
    deps,
    account,
    concept,
    user,
    financialRecord,
  }
}
describe("Telegram income", () => {
  it.each([AccountType.CASH, AccountType.BANK, AccountType.WALLET])(
    "books %s with exact money, UTC day and confirmed voucher",
    async (type) => {
      const f = fixture(type)
      if (type !== AccountType.CASH) f.input.response.income!.amount = "200.000"
      await f.service.execute(f.input)
      const request = f.execute.mock.calls[0]![0]
      expect(request).toMatchObject({
        financialRecordType: FinancialRecordType.INCOME,
        amount: 200,
        createdBy: "ERP User",
        source: "AUTO",
        reference: { type: "TELEGRAM_INCOME" },
        date: new Date(type === AccountType.CASH ? "2026-01-01" : "2026-10-03"),
        status: type === AccountType.CASH ? "RECONCILED" : "CLEARED",
      })
      expect(request).not.toHaveProperty("costCenter")
      expect(request).not.toHaveProperty("bankingExternalReference")
      if (type === AccountType.CASH) {
        expect(request).not.toHaveProperty("voucher")
        expect(f.store).not.toHaveBeenCalled()
      } else {
        expect(request.voucher).toBe("voucher-current")
        expect(f.store).toHaveBeenCalledWith(f.input.attachments)
      }
    }
  )
  const mutations: Record<string, (f: ReturnType<typeof fixture>) => void> = {
    "foreign account": (f) => (f.account.getChurchId = () => "other"),
    "foreign concept": (f) => (f.concept.getChurchId = () => "other"),
    "inactive account": (f) =>
      (f.account.toPrimitives = () => ({ active: false })),
    "inactive concept": (f) => (f.concept.isDisable = () => true),
    "missing bank": (f) => (f.account.getSource = () => ({ bankId: "" })),
    "whitespace bank": (f) => (f.account.getSource = () => ({ bankId: "   " })),
    "non-string bank": (f) => (f.account.getSource = () => ({ bankId: 42 })),
    "missing bank source": (f) => (f.account.getSource = () => undefined),
    "inactive bank": (f) =>
      (f.deps.banks.one = jest.fn(async () => ({
        getChurchId: () => "church-1",
        isActive: () => false,
      })) as never),
    "missing bank record": (f) =>
      (f.deps.banks.one = jest.fn(async () => undefined) as never),
    "foreign bank": (f) =>
      (f.deps.banks.one = jest.fn(async () => ({
        getChurchId: () => "other",
        isActive: () => true,
      })) as never),
    "invalid timezone": (f) => (f.input.timezone = "America/SaoPaulo"),
    "blank timezone": (f) => (f.input.timezone = "   "),
    investment: (f) => (f.account.getType = () => AccountType.INVESTMENT),
    "wrong mode": (f) => (f.account.getType = () => AccountType.CASH),
    "wrong church": (f) => (f.user.getChurchId = () => "other"),
    unlinked: (f) => (f.user.hasTelegramBotConnected = () => false),
    revoked: (f) => (f.deps.access.can = async () => false),
    "manual bank amount": (f) => (f.input.receivedAmount = "1.00"),
    subcent: (f) => (f.input.response.income!.amount = "200.001"),
    overflow: (f) => (f.input.response.income!.amount = "900719925474099.91"),
    future: (f) => (f.input.response.income!.date = "2999-01-01"),
    "invalid date": (f) => (f.input.response.income!.date = "2026-02-29"),
    "outside catalog": (f) => (f.input.requestedFinancialConcepts = []),
    "replaced matched id": (f) =>
      (f.input.selectedFinancialConceptId = "other"),
    "invalid document": (f) => (f.input.response.status = "INVALID"),
    "closed month": (f) =>
      (f.deps.financialMonth.validate = async () => {
        throw new (class extends DomainException {
          name = "FINANCIAL_MONTH_CLOSED"
          message = "closed"
        })()
      }),
    conflict: (f) => {
      f.deps.financialRecords.one = async () => f.financialRecord as never
      f.financialRecord.matchesRequest = () => false
    },
    void: (f) => {
      f.deps.financialRecords.one = async () => f.financialRecord as never
      f.financialRecord.isSettled = () => false
    },
  }
  it("registers an external income in a provider-connected BANK account", async () => {
    const f = fixture()
    f.deps.banks.one = jest.fn(async () => ({
      getChurchId: () => "church-1",
      isActive: () => true,
      isConnectedProvider: () => true,
    })) as never

    await f.service.execute(f.input)

    expect(f.execute).toHaveBeenCalledTimes(1)
  })

  it.each(Object.keys(mutations))("rejects %s before upload", async (key) => {
    const f = fixture()
    mutations[key]!(f)
    await expect(f.service.execute(f.input)).rejects.toThrow()
    expect(f.store).not.toHaveBeenCalled()
    expect(f.execute).not.toHaveBeenCalled()
  })
  it("classifies an invalid timezone as a non-retryable document failure", async () => {
    const f = fixture()
    f.input.timezone = "America/SaoPaulo"

    await expect(f.service.execute(f.input)).rejects.toMatchObject({
      category: "document",
      retryable: false,
    })
    expect(f.store).not.toHaveBeenCalled()
    expect(f.execute).not.toHaveBeenCalled()
  })
  it("does not fall back to another timezone when the church timezone is blank", async () => {
    const f = fixture()
    f.input.timezone = "   "

    await expect(f.service.execute(f.input)).rejects.toMatchObject({
      category: "document",
      retryable: false,
    })
    expect(f.store).not.toHaveBeenCalled()
    expect(f.execute).not.toHaveBeenCalled()
  })
  it("keeps the voucher when the commit outcome is unknown", async () => {
    const f = fixture()
    f.execute.mockRejectedValueOnce(new Error("unknown commit"))
    await expect(f.service.execute(f.input)).rejects.toThrow()
    expect(f.deleteFile).not.toHaveBeenCalled()
  })
  it("removes only the losing voucher", async () => {
    const f = fixture()
    f.financialRecord.getVoucher = () => "winner"
    await f.service.execute(f.input)
    expect(f.deleteFile).toHaveBeenCalledWith("voucher-current")
  })
})
