import {
  TelegramIncomeRegistration,
  type TelegramIncomeRegistrationInput,
  deterministicTelegramIncomeFinancialRecordId,
} from "@/package/chatbot/services/TelegramIncomeRegistration"
import { deterministicTelegramExpenseFinancialRecordId } from "@/package/chatbot/services/TelegramExpenseRegistration"
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "bun:test"
import {
  MongoClientFactory,
  MongoRepository,
} from "@abejarano/ts-mongodb-criteria"
import { FinancialYearMongoRepository } from "@/ConsolidatedFinancial/infrastructure"
import { FinancialMonthValidator } from "@/ConsolidatedFinancial/applications"
import { FinanceRecordMongoRepository } from "@/Financial/infrastructure/persistence/FinanceRecordMongoRepository"
import { AvailabilityAccountMongoRepository } from "@/FinanceConfig/infrastructure/presistence/AvailabilityAccountMongoRepository"
import { AvailabilityAccountMasterMongoRepository } from "@/Financial/infrastructure/persistence/AvailabilityAccountMasterMongoRepository"
import { CostCenterMasterMongoRepository } from "@/Financial/infrastructure/persistence/CostCenterMasterMongoRepository"
import { FinancialConfigurationMongoRepository } from "@/FinanceConfig/infrastructure/presistence/FinancialConfigurationMongoRepository"
import { FinancialConceptMongoRepository } from "@/FinanceConfig/infrastructure/presistence/FinancialConceptMongoRepository"
import { UpdateAvailabilityAccount } from "@/FinanceConfig/applications"
import { MovementBankMongoRepository } from "@/Banking/infrastructure/persistence/MovementBankMongoRepository"
import { BankMongoRepository } from "@/Banking/infrastructure/persistence/BankMongoRepository"
import { RecurringPaymentsMongoRepository } from "@/Financial/infrastructure/persistence/RecurringPaymentsMongoRepository"
import { AccountsPayableMongoRepository } from "@/AccountsPayable/infrastructure/persistence/AccountsPayableMongoRepository"
import { AccountsReceivableMongoRepository } from "@/AccountsReceivable/infrastructure/persistence/AccountsReceivableMongoRepository"
import { PurchaseMongoRepository } from "@/Purchases/infrastructure/persistence/PurchaseMongoRepository"
import { ApplyFinancialRecordEffects } from "@/Financial/applications/financeRecord/ApplyFinancialRecordEffects"
import { createApplyFinancialRecordEffects } from "@/Financial/infrastructure/factories/FinancialRecordUseCaseFactory"
import { CreateFinancialRecord } from "@/Financial/applications/financeRecord/CreateFinancialRecord"
import { UpdateFinancialRecord } from "@/Financial/applications/financeRecord/UpdateFinancialRecord"
import { CancelFinancialRecord } from "@/Financial/applications/financeRecord/CancelFinancialRecord"
import { CreateInternalTransfer } from "@/Financial/applications/financeRecord/CreateInternalTransfer"
import { ReverseInternalTransfer } from "@/Financial/applications/financeRecord/ReverseInternalTransfer"
import { RecordPurchase } from "@/Purchases/applications/RecordPurchase"
import { Purchase } from "@/Purchases/domain"
import type { PurchaseItem } from "@/Purchases/domain"
import {
  TelegramPurchaseRegistration,
  type TelegramPurchaseRegistrationDependencies,
} from "@/package/chatbot/services/TelegramPurchaseRegistration"
import {
  TelegramExpenseRegistration,
  type TelegramExpenseRegistrationDependencies,
} from "@/package/chatbot/services/TelegramExpenseRegistration"
import type {
  GloriaAssistanceExpenseResponse,
  GloriaAssistanceResponse,
} from "@/package/chatbot/services/GloriaAssistance.client"
import { PayAccountPayable } from "@/AccountsPayable/applications/PayAccountPayable"
import { PayAccountReceivable } from "@/AccountsReceivable/applications/PayAccountReceivable"
import {
  AccountType,
  ConceptType,
  FinancialConcept,
  FinancialRecordSource,
  FinancialRecordStatus,
  FinancialRecordType,
  StatementCategory,
} from "@/Financial/domain"
import type { FinancialRecordCreateQueue } from "@/Financial/domain"
import type { IQueueService } from "@/package/queue/domain"
import { AmountValue } from "@/Shared/domain"
import { Urn } from "@/Shared/adapter/Urn"
import { DateBR } from "@/Shared/helpers"

const testMongoUri = process.env.MONGO_TEST_URI

if (testMongoUri) {
  process.env.MONGO_URI = testMongoUri
}

const CHURCH_ID = "church-1"
const BANK_ID = "bank-1"
const COST_CENTER_ID = "cost-center-1"
const ACCOUNT_BANK_ID = "account-bank"
const ACCOUNT_CASH_ID = "account-cash"
const ACCOUNT_USD_ID = "account-usd"

const suite = testMongoUri ? describe : describe.skip

suite("Financial transaction consistency (MongoDB replica set)", () => {
  let db: ReturnType<
    Awaited<ReturnType<typeof MongoClientFactory.createClient>>["db"]
  >

  beforeAll(async () => {
    process.env.MONGO_URI = testMongoUri!
    const client = await MongoClientFactory.createClient()
    db = client.db()

    const registry = (MongoRepository as any).indexRegistry
    registry.add("availability_accounts_master")
    registry.add("cost_centers_master")

    for (const [collectionName, indexName] of [
      [
        "availability_accounts_master",
        "idx_availability_account_master_id_unique",
      ],
      ["cost_centers_master", "idx_cost_center_master_id_unique"],
    ]) {
      const collectionExists = await db
        .listCollections({ name: collectionName }, { nameOnly: true })
        .hasNext()
      if (collectionExists) {
        const existingIndexes = await db
          .collection(collectionName)
          .listIndexes()
          .toArray()
        if (existingIndexes.some((index) => index.name === indexName)) {
          await db.collection(collectionName).dropIndex(indexName)
        }
      }
    }

    await db.collection("availability_accounts_master").createIndex(
      { availabilityAccountMasterId: 1 },
      {
        unique: true,
        name: "idx_availability_account_master_id_unique",
        partialFilterExpression: {
          availabilityAccountMasterId: { $exists: true },
        },
      }
    )
    await db.collection("cost_centers_master").createIndex(
      { churchId: 1, costCenterMasterId: 1 },
      {
        unique: true,
        name: "idx_cost_center_master_id_unique",
        partialFilterExpression: { costCenterMasterId: { $exists: true } },
      }
    )
  })

  afterAll(async () => {
    await MongoClientFactory.closeClient()
  })

  beforeEach(async () => {
    const collections = await db.listCollections().toArray()
    for (const collection of collections) {
      await db.collection(collection.name).deleteMany({})
    }
    await seedStandardMonths()
    await db.collection("churches").insertOne({
      churchId: CHURCH_ID,
      name: "Church",
      costCenters: [
        {
          costCenterId: COST_CENTER_ID,
          name: "Cost Center",
          churchId: CHURCH_ID,
          active: true,
          category: "ESPECIAL_PROJECT",
          description: "",
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
          responsible: {
            memberId: "member-1",
            name: "Responsible",
            email: "r@example.com",
            phone: "555",
          },
        },
      ],
      banks: [
        {
          bankId: BANK_ID,
          churchId: CHURCH_ID,
          name: "Bank",
          tag: "BANK",
          active: true,
          accountType: "CHECKING",
          addressInstancePayment: "",
          bankInstruction: "",
        },
      ],
    })
    await seedAccount(ACCOUNT_BANK_ID, {
      accountType: AccountType.BANK,
      balance: 1000,
      symbol: "R$",
      bankId: BANK_ID,
    })
    await seedAccount(ACCOUNT_CASH_ID, {
      accountType: AccountType.CASH,
      balance: 1000,
      symbol: "R$",
    })
    await seedAccount(ACCOUNT_USD_ID, {
      accountType: AccountType.BANK,
      balance: 1000,
      symbol: "US$",
      bankId: BANK_ID,
    })
  })

  async function seedStandardMonths(churchId = CHURCH_ID) {
    const currentYear = new Date().getUTCFullYear()
    const years = Array.from(new Set([2026, currentYear]))
    for (const year of years) {
      for (let month = 1; month <= 12; month++) {
        await db.collection("financial_months").updateOne(
          { financialMonthId: `${year}-${month}:${churchId}` },
          {
            $set: {
              financialMonthId: `${year}-${month}:${churchId}`,
              churchId,
              month,
              year,
              closed: false,
            },
          },
          { upsert: true }
        )
      }
    }
  }

  async function seedAccount(
    availabilityAccountId: string,
    options: {
      accountType: AccountType
      balance: number
      symbol: string
      bankId?: string
    }
  ) {
    await db.collection("availability_accounts").insertOne({
      churchId: CHURCH_ID,
      availabilityAccountId,
      accountName: availabilityAccountId,
      balance: options.balance,
      active: true,
      accountType: options.accountType,
      lastUpdate: new Date("2026-01-01T00:00:00.000Z"),
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      source: options.bankId ? { bankId: options.bankId } : undefined,
      symbol: options.symbol,
    })
  }

  function buildConcept(overrides: Record<string, unknown> = {}) {
    return FinancialConcept.fromPrimitives({
      financialConceptId: "concept-1",
      name: "Concept",
      description: "Concept description",
      active: true,
      type: ConceptType.INCOME,
      statementCategory: StatementCategory.REVENUE,
      churchId: CHURCH_ID,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      affectsCashFlow: true,
      affectsResult: true,
      affectsBalance: false,
      isOperational: true,
      ...overrides,
    })
  }

  function recordArgs(
    overrides: Partial<FinancialRecordCreateQueue> = {}
  ): FinancialRecordCreateQueue {
    return {
      financialRecordId: "urn:financialRecord:record-1",
      churchId: CHURCH_ID,
      amount: 100,
      description: "Movement",
      date: new Date("2026-10-15T00:00:00.000Z"),
      financialRecordType: FinancialRecordType.INCOME,
      source: FinancialRecordSource.MANUAL,
      status: FinancialRecordStatus.CLEARED,
      financialConcept: buildConcept(),
      availabilityAccount: accountFrom("account-bank", {
        type: AccountType.BANK,
        symbol: "R$",
        bankId: BANK_ID,
      }),
      createdBy: "user-1",
      ...overrides,
    }
  }

  function accountFrom(
    id: string,
    options: {
      type: AccountType
      symbol: string
      bankId?: string
      balance?: number
    }
  ) {
    return {
      churchId: CHURCH_ID,
      availabilityAccountId: id,
      accountName: id,
      balance: options.balance ?? 1000,
      active: true,
      accountType: options.type,
      lastUpdate: new Date("2026-01-01T00:00:00.000Z"),
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      source: options.bankId ? { bankId: options.bankId } : undefined,
      symbol: options.symbol,
      aggregateId: id,
    }
  }

  function createUseCaseWithOverrides(overrides: {
    financialRecordRepository?: any
    availabilityAccountRepository?: any
    availabilityAccountMasterRepository?: any
    costCenterMasterRepository?: any
    movementBankRepository?: any
    bankRepository?: any
  }) {
    const effects = new ApplyFinancialRecordEffects(
      overrides.availabilityAccountRepository ??
        AvailabilityAccountMongoRepository.getInstance(),
      overrides.availabilityAccountMasterRepository ??
        AvailabilityAccountMasterMongoRepository.getInstance(),
      FinancialConfigurationMongoRepository.getInstance(),
      overrides.costCenterMasterRepository ??
        CostCenterMasterMongoRepository.getInstance(),
      overrides.movementBankRepository ??
        MovementBankMongoRepository.getInstance(),
      overrides.bankRepository ?? BankMongoRepository.getInstance()
    )

    return new CreateFinancialRecord(
      FinancialYearMongoRepository.getInstance(),
      overrides.financialRecordRepository ??
        FinanceRecordMongoRepository.getInstance(),
      effects,
      RecurringPaymentsMongoRepository.getInstance()
    )
  }

  function createStandardUseCase() {
    return createUseCaseWithOverrides({})
  }

  function createPurchaseUseCase(
    createFinancialRecord: any = createStandardUseCase()
  ) {
    return new RecordPurchase(
      PurchaseMongoRepository.getInstance(),
      AvailabilityAccountMongoRepository.getInstance(),
      FinancialConfigurationMongoRepository.getInstance(),
      FinancialConceptMongoRepository.getInstance(),
      createFinancialRecord,
      FinanceRecordMongoRepository.getInstance()
    )
  }

  function createTelegramPurchaseRegistration() {
    let uploadNumber = 0
    const receiptStorage = {
      store: jest.fn(async () => {
        uploadNumber += 1
        return `telegram/invoice-${uploadNumber}.pdf`
      }),
    }
    const storage = { deleteFile: jest.fn(async () => undefined) }
    const user = {
      isActive: true,
      hasTelegramBotConnected: () => true,
      getChurchId: () => CHURCH_ID,
      getTelegramId: () => "telegram-user-1",
      getTelegramChatId: () => "telegram-chat-1",
      getName: () => "ERP User",
    }
    const dependencies: TelegramPurchaseRegistrationDependencies = {
      access: { can: jest.fn(async () => true) },
      users: { findByUserId: jest.fn(async () => user as never) },
      accounts: AvailabilityAccountMongoRepository.getInstance(),
      configuration: FinancialConfigurationMongoRepository.getInstance(),
      concepts: FinancialConceptMongoRepository.getInstance(),
      purchases: PurchaseMongoRepository.getInstance(),
      financialMonth: new FinancialMonthValidator(
        FinancialYearMongoRepository.getInstance()
      ),
      receiptStorage,
      recordPurchase: createPurchaseUseCase(),
      storage,
    }
    return {
      service: new TelegramPurchaseRegistration(dependencies),
      receiptStorage,
      storage,
    }
  }

  function telegramPurchaseResponse(
    classification: "MATCHED" | "UNDEFINED"
  ): GloriaAssistanceResponse {
    return {
      requestId: "assistance-integration-1",
      operationType: "PURCHASE",
      status: "VALID",
      purchase: {
        purchaseDate: "2026-10-15",
        currency: "BRL",
        total: "85.92",
        tax: "7.50",
        items: [
          { name: "Product", quantity: "48", price: "1.89", total: "85.92" },
        ],
      },
      issues: [],
      financialConcept: {
        financialConceptId:
          classification === "MATCHED" ? "concept-purchase" : null,
        status: classification,
      },
    }
  }

  function telegramPurchaseInput(
    sessionId: string,
    response: GloriaAssistanceResponse,
    selectedFinancialConceptId?: string
  ) {
    return {
      churchId: CHURCH_ID,
      userId: "user-1",
      chatId: "telegram-chat-1",
      telegramUserId: "telegram-user-1",
      action: "PURCHASE" as const,
      sessionId,
      description: "Office purchase",
      costCenterId: COST_CENTER_ID,
      availabilityAccountId: ACCOUNT_BANK_ID,
      attachments: [
        { fileId: "telegram-file-1", mimeType: "image/jpeg", messageId: 1 },
      ],
      response,
      requestedFinancialConcepts: [
        { financialConceptId: "concept-purchase", name: "Purchase" },
      ],
      ...(selectedFinancialConceptId ? { selectedFinancialConceptId } : {}),
    }
  }

  function purchaseRequest(
    overrides: {
      sessionId?: string
      total?: number
      tax?: number
      items?: PurchaseItem[]
    } = {}
  ) {
    return {
      churchId: CHURCH_ID,
      financialConceptId: "concept-purchase",
      purchaseDate: new Date("2026-10-15T00:00:00.000Z"),
      tax: overrides.tax ?? 0,
      description: "Assistance purchase",
      invoice: "voucher-key",
      items: overrides.items ?? [{ quantity: 1, price: 500, name: "Item" }],
      availabilityAccountId: "account-idempotent",
      costCenterId: COST_CENTER_ID,
      createdBy: "user-1",
      sessionId: overrides.sessionId ?? "assistance-session-1",
      total: overrides.total === undefined ? 500 : overrides.total,
    }
  }

  async function seedPurchaseConcept() {
    await db.collection("financial_concepts").insertOne(
      buildConcept({
        financialConceptId: "concept-purchase",
        type: ConceptType.PURCHASE,
        statementCategory: StatementCategory.OPEX,
      }).toPrimitives()
    )
  }

  async function seedExpenseConcept() {
    await db.collection("financial_concepts").insertOne(
      buildConcept({
        financialConceptId: "concept-expense",
        type: ConceptType.OUTGO,
        statementCategory: StatementCategory.OPEX,
      }).toPrimitives()
    )
  }

  function createTelegramExpenseRegistration(
    createFinancialRecord: any = createStandardUseCase()
  ) {
    let uploadNumber = 0
    const uploadedVouchers: string[] = []
    const receiptStorage = {
      store: jest.fn(async () => {
        uploadNumber += 1
        const voucher = `telegram/expense-${uploadNumber}.pdf`
        uploadedVouchers.push(voucher)
        return voucher
      }),
    }
    const storage = { deleteFile: jest.fn(async () => undefined) }
    const user = {
      isActive: true,
      getUserId: () => "user-1",
      hasTelegramBotConnected: () => true,
      getChurchId: () => CHURCH_ID,
      getTelegramId: () => "telegram-user-1",
      getTelegramChatId: () => "telegram-chat-1",
      getName: () => "ERP User",
    }
    const dependencies: TelegramExpenseRegistrationDependencies = {
      access: { can: jest.fn(async () => true) },
      users: { findByUserId: jest.fn(async () => user as never) },
      accounts: AvailabilityAccountMongoRepository.getInstance(),
      configuration: FinancialConfigurationMongoRepository.getInstance(),
      concepts: FinancialConceptMongoRepository.getInstance(),
      financialRecords: FinanceRecordMongoRepository.getInstance(),
      financialMonth: new FinancialMonthValidator(
        FinancialYearMongoRepository.getInstance()
      ),
      receiptStorage,
      createFinancialRecord,
      storage,
    }
    return {
      service: new TelegramExpenseRegistration(dependencies),
      dependencies,
      receiptStorage,
      storage,
      uploadedVouchers,
    }
  }

  function telegramExpenseResponse(): GloriaAssistanceExpenseResponse {
    return {
      requestId: "assistance-expense-integration-1",
      operationType: "EXPENSE",
      status: "VALID",
      expense: {
        date: "2026-10-15",
        currency: "BRL",
        amount: "85.92",
      },
      issues: [],
      financialConcept: {
        financialConceptId: "concept-expense",
        status: "MATCHED",
      },
    }
  }

  function telegramExpenseInput(sessionId: string) {
    return {
      churchId: CHURCH_ID,
      userId: "user-1",
      chatId: "telegram-chat-1",
      telegramUserId: "telegram-user-1",
      action: "EXPENSE" as const,
      sessionId,
      description: "Office expense",
      costCenterId: COST_CENTER_ID,
      availabilityAccountId: ACCOUNT_BANK_ID,
      attachments: [
        { fileId: "telegram-file-1", mimeType: "image/jpeg", messageId: 1 },
      ],
      response: telegramExpenseResponse(),
      requestedFinancialConcepts: [
        { financialConceptId: "concept-expense", name: "Expense" },
      ],
    }
  }

  function createFinancialRecord(
    overrides: Partial<FinancialRecordCreateQueue> = {}
  ) {
    return createStandardUseCase().execute(recordArgs(overrides))
  }

  async function getAccount(id: string) {
    return db
      .collection("availability_accounts")
      .findOne({ availabilityAccountId: id })
  }

  async function getMaster(
    accountId: string,
    period: { year: number; month: number }
  ) {
    return db.collection("availability_accounts_master").findOne({
      availabilityAccountMasterId: `${period.month}-${period.year}-${accountId}`,
    })
  }

  async function getCostCenterMaster(
    costCenterId: string,
    period: { year: number; month: number },
    symbol = "R$"
  ) {
    return db.collection("cost_centers_master").findOne({
      costCenterMasterId: `${period.month}-${period.year}-${costCenterId}-${symbol}`,
    })
  }

  async function effectState() {
    return {
      balance: (await getAccount(ACCOUNT_BANK_ID))?.balance,
      records: await db.collection("financial_records").countDocuments({}),
      masters: await db
        .collection("availability_accounts_master")
        .countDocuments({}),
      costCenters: await db
        .collection("cost_centers_master")
        .countDocuments({}),
      movements: await db.collection("movement_bank").countDocuments({}),
    }
  }

  const unchangedEffects = {
    balance: 1000,
    records: 0,
    masters: 0,
    costCenters: 0,
    movements: 0,
  }

  it("rejects a stored account linked to a foreign bank without any effects", async () => {
    const foreignChurch = "synthetic-church-b"
    const foreignBank = "synthetic-bank-b"
    await db.collection("churches").insertOne({
      churchId: foreignChurch,
      banks: [
        {
          bankId: foreignBank,
          churchId: foreignChurch,
          name: "Foreign bank",
          active: true,
          accountType: "CHECKING",
        },
      ],
    })
    await db.collection("availability_accounts").insertOne({
      churchId: foreignChurch,
      availabilityAccountId: "synthetic-account-b",
      balance: 500,
      accountType: "BANK",
      source: { bankId: foreignBank },
      symbol: "R$",
    })
    await db
      .collection("availability_accounts")
      .updateOne(
        { availabilityAccountId: ACCOUNT_BANK_ID, churchId: CHURCH_ID },
        { $set: { source: { bankId: foreignBank } } }
      )
    await expect(
      createFinancialRecord({
        availabilityAccount: accountFrom(ACCOUNT_BANK_ID, {
          type: AccountType.BANK,
          symbol: "R$",
          bankId: foreignBank,
        }),
      })
    ).rejects.toMatchObject({ name: "BANK_NOT_FOUND" })
    expect(await effectState()).toEqual(unchangedEffects)
    expect((await getAccount("synthetic-account-b"))?.balance).toBe(500)
  })

  it("rejects a financial record linked to a foreign recurrence without any effects", async () => {
    const foreignChurch = "synthetic-church-b"
    const foreignRecurrence = "synthetic-recurring-b"
    const externalReference =
      "urn:recurringPayment:synthetic-recurring-b:2026-11"
    const payment = {
      competence: "2026-11",
      externalReference,
      amount: 100,
      paymentMethod: "PIX",
      bankId: "synthetic-bank-b",
      availabilityAccountId: "synthetic-account-b",
      status: "PAID",
      updatedAt: new Date("2026-11-04T12:00:00.000Z"),
    }
    await db.collection("recurringPayments").insertOne({
      recurringPaymentId: foreignRecurrence,
      churchId: foreignChurch,
      financialConceptId: "synthetic-concept-b",
      costCenterId: "synthetic-center-b",
      name: "Foreign recurrence",
      type: "FIXED",
      amount: 100,
      dayOfMonth: 10,
      status: "ACTIVE",
      currentPayment: payment,
    })
    await expect(
      createFinancialRecord({
        financialRecordType: FinancialRecordType.OUTGO,
        source: FinancialRecordSource.AUTO,
        status: FinancialRecordStatus.RECONCILED,
        financialConcept: buildConcept({ type: ConceptType.OUTGO }),
        costCenter: {
          costCenterId: COST_CENTER_ID,
          churchId: CHURCH_ID,
          name: "Cost Center",
        } as never,
        recurringPaymentId: foreignRecurrence,
        recurringCompetence: "2026-11",
        reference: { type: "RECURRING_PAYMENT", entityId: foreignRecurrence },
        bankingExternalReference: externalReference,
      })
    ).rejects.toMatchObject({ name: "RECURRING_PAYMENT_NOT_FOUND" })
    expect(await effectState()).toEqual(unchangedEffects)
    const foreign = await db
      .collection("recurringPayments")
      .findOne({ recurringPaymentId: foreignRecurrence })
    expect(foreign?.currentPayment).toEqual(payment)
  })

  it("rejects missing, duplicate and ambiguous embedded bank ownership with rollback", async () => {
    const valid = {
      bankId: BANK_ID,
      churchId: CHURCH_ID,
      name: "Bank",
      active: false,
      accountType: "CHECKING",
    }
    for (const banks of [
      [],
      [valid, valid],
      [{ ...valid, bankId: [BANK_ID, "ambiguous"] }],
      [{ ...valid, churchId: "foreign" }],
      [{ ...valid, churchId: [CHURCH_ID, "foreign"] }],
    ]) {
      await db
        .collection("churches")
        .updateOne({ churchId: CHURCH_ID }, { $set: { banks } })
      await expect(createFinancialRecord()).rejects.toMatchObject({
        name: "BANK_NOT_FOUND",
      })
      expect(await effectState()).toEqual(unchangedEffects)
    }
    await db
      .collection("churches")
      .updateOne(
        { churchId: CHURCH_ID },
        { $set: { banks: [valid], churchId: [CHURCH_ID, "foreign"] } }
      )
    await expect(createFinancialRecord()).rejects.toMatchObject({
      name: "BANK_NOT_FOUND",
    })
    expect(await effectState()).toEqual(unchangedEffects)
    await db
      .collection("churches")
      .updateOne({ churchId: CHURCH_ID }, { $set: { churchId: CHURCH_ID } })
    const duplicate = await db
      .collection("churches")
      .insertOne({ churchId: CHURCH_ID, banks: [valid] })
    await expect(createFinancialRecord()).rejects.toMatchObject({
      name: "BANK_NOT_FOUND",
    })
    expect(await effectState()).toEqual(unchangedEffects)
    await db.collection("churches").deleteOne({ _id: duplicate.insertedId })
    // A legitimate historical bank can be inactive; its ownership still holds.
    await db
      .collection("churches")
      .updateOne({ churchId: CHURCH_ID }, { $set: { banks: [valid] } })
    await db
      .collection("availability_accounts")
      .updateOne(
        { availabilityAccountId: ACCOUNT_BANK_ID },
        { $set: { active: false } }
      )
    await createFinancialRecord()
    expect(await effectState()).toEqual({
      ...unchangedEffects,
      balance: 1100,
      records: 1,
      masters: 1,
      movements: 1,
    })
    expect((await db.collection("movement_bank").findOne({}))?.churchId).toBe(
      CHURCH_ID
    )
  })

  it("rejects mismatched record account, concept and cost center ownership without effects", async () => {
    const account = accountFrom(ACCOUNT_BANK_ID, {
      type: AccountType.BANK,
      symbol: "R$",
      bankId: BANK_ID,
    })
    for (const overrides of [
      { availabilityAccount: { ...account, churchId: "foreign" } },
      { financialConcept: buildConcept({ churchId: "foreign" }) },
      {
        costCenter: {
          costCenterId: COST_CENTER_ID,
          churchId: "foreign",
          name: "Foreign center",
        } as never,
      },
      {
        costCenter: {
          costCenterId: COST_CENTER_ID,
          churchId: [CHURCH_ID, "foreign"],
          name: "Ambiguous center",
        } as never,
      },
    ]) {
      await expect(createFinancialRecord(overrides)).rejects.toThrow()
      expect(await effectState()).toEqual(unchangedEffects)
    }
    await db
      .collection("availability_accounts")
      .updateOne(
        { availabilityAccountId: ACCOUNT_BANK_ID },
        { $set: { churchId: "foreign" } }
      )
    await expect(createFinancialRecord()).rejects.toThrow()
    expect(await effectState()).toEqual(unchangedEffects)
  })

  it("requires exact recurring ownership, reference, competence and current payment; historical retry stays idempotent", async () => {
    const recurringPaymentId = "synthetic-recurring-a"
    const recurringCompetence = "2026-11"
    const bankingExternalReference =
      "urn:recurringPayment:synthetic-recurring-a:2026-11"
    const payment = {
      competence: recurringCompetence,
      externalReference: bankingExternalReference,
      amount: 100,
      paymentMethod: "PIX",
      bankId: BANK_ID,
      availabilityAccountId: ACCOUNT_BANK_ID,
      status: "PAID",
      updatedAt: new Date("2026-11-04T12:00:00.000Z"),
    }
    const own = {
      recurringPaymentId,
      churchId: CHURCH_ID,
      financialConceptId: "concept-1",
      costCenterId: COST_CENTER_ID,
      name: "Own recurrence",
      type: "FIXED",
      amount: 100,
      dayOfMonth: 10,
      status: "ACTIVE",
      currentPayment: payment,
    }
    const args = {
      financialRecordType: FinancialRecordType.OUTGO,
      source: FinancialRecordSource.AUTO,
      status: FinancialRecordStatus.RECONCILED,
      financialConcept: buildConcept({ type: ConceptType.OUTGO }),
      costCenter: {
        costCenterId: COST_CENTER_ID,
        churchId: CHURCH_ID,
        name: "Cost Center",
      } as never,
      recurringPaymentId,
      recurringCompetence,
      reference: { type: "RECURRING_PAYMENT", entityId: recurringPaymentId },
      bankingExternalReference,
    }
    // Missing recurrence must not be treated as ordinary financial history.
    await expect(createFinancialRecord(args)).rejects.toMatchObject({
      name: "RECURRING_PAYMENT_NOT_FOUND",
    })
    expect(await effectState()).toEqual(unchangedEffects)
    await db.collection("recurringPayments").insertOne(own)
    for (const override of [
      { reference: undefined },
      { recurringPaymentId: undefined },
      { recurringCompetence: "2026-13" },
      { reference: { type: "RECURRING_PAYMENT", entityId: "foreign" } },
      { bankingExternalReference: "incorrect-reference" },
      { recurringCompetence: "2026-12" },
    ]) {
      await expect(
        createFinancialRecord({ ...args, ...override })
      ).rejects.toThrow()
      expect(await effectState()).toEqual(unchangedEffects)
      expect(
        (
          await db
            .collection("recurringPayments")
            .findOne({ recurringPaymentId })
        )?.currentPayment
      ).toEqual(payment)
    }
    for (const currentPayment of [
      { ...payment, availabilityAccountId: "foreign" },
      { ...payment, bankId: "foreign" },
      { ...payment, competence: "2026-12" },
    ]) {
      await db
        .collection("recurringPayments")
        .updateOne({ recurringPaymentId }, { $set: { currentPayment } })
      await expect(createFinancialRecord(args)).rejects.toThrow()
      expect(await effectState()).toEqual(unchangedEffects)
      expect(
        (
          await db
            .collection("recurringPayments")
            .findOne({ recurringPaymentId })
        )?.currentPayment
      ).toEqual(currentPayment)
    }
    await db
      .collection("recurringPayments")
      .updateOne(
        { recurringPaymentId },
        { $set: { churchId: "foreign", currentPayment: payment } }
      )
    await expect(createFinancialRecord(args)).rejects.toMatchObject({
      name: "RECURRING_PAYMENT_NOT_FOUND",
    })
    expect(await effectState()).toEqual(unchangedEffects)
    await db
      .collection("recurringPayments")
      .updateOne({ recurringPaymentId }, { $set: { churchId: CHURCH_ID } })
    await createFinancialRecord(args)
    const realized = {
      balance: 900,
      records: 1,
      masters: 1,
      costCenters: 1,
      movements: 1,
    }
    expect(await effectState()).toEqual(realized)
    expect(
      (await db.collection("recurringPayments").findOne({ recurringPaymentId }))
        ?.currentPayment
    ).toBeUndefined()
    // The durable record proves an equivalent retry; no active payment required.
    await createFinancialRecord(args)
    expect(await effectState()).toEqual(realized)
    // Later manual competence does not require a current provider payment or
    // an active configuration at the time an already authorized job executes.
    await db
      .collection("recurringPayments")
      .updateOne({ recurringPaymentId }, { $set: { status: "INACTIVE" } })
    await createFinancialRecord({
      ...args,
      financialRecordId: "urn:financialRecord:manual-recurring-a",
      recurringCompetence: "2026-12",
      bankingExternalReference: undefined,
      source: FinancialRecordSource.MANUAL,
      status: FinancialRecordStatus.CLEARED,
    })
    expect(await effectState()).toEqual({
      balance: 800,
      records: 2,
      masters: 2,
      costCenters: 2,
      movements: 2,
    })
  })

  it("does not upsert a fabricated or foreign status update; preserves persisted identity", async () => {
    const actual = await createFinancialRecord({
      status: FinancialRecordStatus.PENDING,
    })
    const real = actual.toPrimitives()
    const updates = new UpdateFinancialRecord(
      FinancialYearMongoRepository.getInstance(),
      FinanceRecordMongoRepository.getInstance(),
      AvailabilityAccountMongoRepository.getInstance(),
      new ApplyFinancialRecordEffects(
        AvailabilityAccountMongoRepository.getInstance(),
        AvailabilityAccountMasterMongoRepository.getInstance(),
        FinancialConfigurationMongoRepository.getInstance(),
        CostCenterMasterMongoRepository.getInstance(),
        MovementBankMongoRepository.getInstance(),
        BankMongoRepository.getInstance()
      )
    )
    const before = { ...unchangedEffects, records: 1 }
    expect(await effectState()).toEqual(before)
    for (const payload of [
      { ...real, churchId: "foreign", id: actual.getId() },
      { ...real, financialRecordId: "missing", id: actual.getId() },
      { ...real, churchId: [CHURCH_ID, "foreign"], id: actual.getId() },
    ]) {
      await expect(
        updates.execute({
          financialRecord: payload,
          status: FinancialRecordStatus.CLEARED,
        })
      ).rejects.toThrow()
      expect(await effectState()).toEqual(before)
      expect(
        (await db.collection("financial_records").findOne({}))?.status
      ).toBe(FinancialRecordStatus.PENDING)
    }
    await updates.execute({
      financialRecord: {
        ...real,
        id: "fabricated-id",
        amount: 90000,
        createdBy: "forged",
        availabilityAccount: { availabilityAccountId: "foreign" },
      },
      status: FinancialRecordStatus.CLEARED,
    })
    expect(await effectState()).toEqual({
      ...unchangedEffects,
      balance: 1100,
      records: 1,
      masters: 1,
      movements: 1,
    })
    expect(await db.collection("financial_records").findOne({})).toMatchObject({
      churchId: CHURCH_ID,
      amount: 100,
      createdBy: "user-1",
      availabilityAccount: { availabilityAccountId: ACCOUNT_BANK_ID },
      status: FinancialRecordStatus.CLEARED,
    })
  })

  it("rolls back transfer and cancellation when an account has a foreign bank binding", async () => {
    const foreignBank = "synthetic-bank-b"
    await db.collection("churches").insertOne({
      churchId: "synthetic-church-b",
      banks: [
        {
          bankId: foreignBank,
          churchId: "synthetic-church-b",
          name: "Foreign bank",
        },
      ],
    })
    await db.collection("financial_concepts").insertOne(
      buildConcept({
        financialConceptId: "concept-transfer",
        type: ConceptType.OUTGO,
        tag: "TRANSFER_INTERNAL",
      }).toPrimitives()
    )
    await db
      .collection("availability_accounts")
      .updateOne(
        { availabilityAccountId: ACCOUNT_BANK_ID },
        { $set: { source: { bankId: foreignBank } } }
      )
    const transfer = new CreateInternalTransfer(
      FinancialYearMongoRepository.getInstance(),
      FinanceRecordMongoRepository.getInstance(),
      AvailabilityAccountMongoRepository.getInstance(),
      FinancialConceptMongoRepository.getInstance(),
      createApplyFinancialRecordEffects()
    )
    await expect(
      transfer.execute({
        churchId: CHURCH_ID,
        fromAvailabilityAccountId: ACCOUNT_BANK_ID,
        toAvailabilityAccountId: ACCOUNT_CASH_ID,
        amount: 100,
        date: new Date("2026-10-15T00:00:00.000Z"),
        createdBy: "user-1",
      })
    ).rejects.toMatchObject({ name: "BANK_NOT_FOUND" })
    expect(await effectState()).toEqual(unchangedEffects)
    expect((await getAccount(ACCOUNT_CASH_ID))?.balance).toBe(1000)
    await db
      .collection("availability_accounts")
      .updateOne(
        { availabilityAccountId: ACCOUNT_BANK_ID },
        { $set: { source: { bankId: BANK_ID } } }
      )
    const record = await createFinancialRecord()
    const before = {
      ...unchangedEffects,
      balance: 1100,
      records: 1,
      masters: 1,
      movements: 1,
    }
    expect(await effectState()).toEqual(before)
    await db
      .collection("availability_accounts")
      .updateOne(
        { availabilityAccountId: ACCOUNT_BANK_ID },
        { $set: { source: { bankId: foreignBank } } }
      )
    const cancel = new CancelFinancialRecord(
      FinancialYearMongoRepository.getInstance(),
      FinanceRecordMongoRepository.getInstance(),
      AvailabilityAccountMongoRepository.getInstance(),
      { dispatch: jest.fn() } as unknown as IQueueService,
      { one: jest.fn(), upsert: jest.fn() } as never,
      createApplyFinancialRecordEffects()
    )
    await expect(
      cancel.execute({
        churchId: CHURCH_ID,
        financialRecordId: record.getFinancialRecordId(),
        createdBy: "user-1",
      })
    ).rejects.toMatchObject({ name: "BANK_NOT_FOUND" })
    expect(await effectState()).toEqual(before)
    expect((await db.collection("financial_records").findOne({}))?.status).toBe(
      FinancialRecordStatus.CLEARED
    )
  })

  it("rolls back all effects if a stored embedded cost center claims another church", async () => {
    await db
      .collection("churches")
      .updateOne(
        { churchId: CHURCH_ID, "costCenters.costCenterId": COST_CENTER_ID },
        { $set: { "costCenters.$.churchId": "foreign" } }
      )
    await expect(
      createFinancialRecord({
        financialRecordType: FinancialRecordType.OUTGO,
        financialConcept: buildConcept({ type: ConceptType.OUTGO }),
        costCenter: {
          costCenterId: COST_CENTER_ID,
          churchId: CHURCH_ID,
          name: "Cost Center",
        } as never,
      })
    ).rejects.toThrow()
    expect(await effectState()).toEqual(unchangedEffects)
  })

  it("requires an embedded bank URN to agree with the exact church root even without an embedded owner", async () => {
    const churchId = Urn.create({ entity: "church", entityId: "synthetic-a" })
    const foreignChurchId = Urn.create({
      entity: "church",
      entityId: "synthetic-b",
    })
    const bankId = Urn.create({
      entity: "bank",
      entityId: "synthetic-bank-a",
      churchId: Urn.id(churchId),
    })
    const foreignBankId = Urn.create({
      entity: "bank",
      entityId: "synthetic-bank-b",
      churchId: Urn.id(foreignChurchId),
    })
    const availabilityAccountId = "synthetic-urn-account"
    await seedStandardMonths(churchId)
    await db
      .collection("churches")
      .insertOne({
        churchId,
        banks: [{ bankId: foreignBankId, name: "Foreign URN bank" }],
      })
    const account = {
      ...accountFrom(availabilityAccountId, {
        type: AccountType.BANK,
        symbol: "R$",
        bankId: foreignBankId,
      }),
      churchId,
    }
    await db.collection("availability_accounts").insertOne(account)
    const args = {
      churchId,
      financialConcept: buildConcept({ churchId }),
      availabilityAccount: account,
    }
    await expect(createFinancialRecord(args)).rejects.toMatchObject({
      name: "BANK_NOT_FOUND",
    })
    expect((await getAccount(availabilityAccountId))?.balance).toBe(1000)
    expect(await db.collection("financial_records").countDocuments({})).toBe(0)
    expect(
      await db.collection("availability_accounts_master").countDocuments({})
    ).toBe(0)
    expect(await db.collection("movement_bank").countDocuments({})).toBe(0)
    await db
      .collection("churches")
      .updateOne(
        { churchId },
        { $set: { banks: [{ bankId, name: "Own URN bank" }] } }
      )
    await db
      .collection("availability_accounts")
      .updateOne(
        { churchId, availabilityAccountId },
        {
          $set: {
            source: { bankId },
            accountName: "Renamed after the queued snapshot",
            active: false,
          },
        }
      )
    await createFinancialRecord({
      ...args,
      availabilityAccount: { ...account, source: { bankId } },
    })
    expect((await getAccount(availabilityAccountId))?.balance).toBe(1100)
    expect(await db.collection("movement_bank").findOne({})).toMatchObject({
      churchId,
      bankId,
      amount: 100,
    })
    expect(await db.collection("financial_records").findOne({})).toMatchObject({
      churchId,
      availabilityAccount: {
        availabilityAccountId,
        accountName: availabilityAccountId,
        symbol: "R$",
      },
    })
  })

  it("registers an income financial record with account, master and bank movement atomically", async () => {
    await createFinancialRecord({
      amount: 200,
      financialConcept: buildConcept({ type: ConceptType.INCOME }),
    })

    expect(await getAccount(ACCOUNT_BANK_ID)).toMatchObject({
      balance: 1200,
    })
    expect(
      await getMaster(ACCOUNT_BANK_ID, { year: 2026, month: 10 })
    ).toMatchObject({
      totalInput: 200,
      totalOutput: 0,
      month: 10,
      year: 2026,
    })
    expect(
      await db.collection("financial_records").countDocuments({
        financialRecordId: "urn:financialRecord:record-1",
      })
    ).toBe(1)
    expect(await db.collection("movement_bank").countDocuments()).toBe(1)
    const movement = await db.collection("movement_bank").findOne({})
    expect(movement).toMatchObject({
      amount: 200,
      operationType: "DEPOSIT",
      bankId: BANK_ID,
      churchId: CHURCH_ID,
    })
  })

  async function seedBankFromAnotherChurch() {
    const bankId = "bank-other-church"
    await db.collection("churches").insertOne({
      churchId: "church-other",
      banks: [{ churchId: "church-other", bankId, name: "Other bank" }],
    })
    return bankId
  }

  it("rolls back realization when the bank source is not owned by the record church", async () => {
    const otherBank = await seedBankFromAnotherChurch()
    for (const bankId of [otherBank, "missing-bank", [BANK_ID]]) {
      const source = { bankId }
      await db
        .collection("availability_accounts")
        .updateOne(
          { availabilityAccountId: ACCOUNT_BANK_ID },
          { $set: { source } }
        )
      await expect(
        createFinancialRecord({
          availabilityAccount: {
            ...accountFrom(ACCOUNT_BANK_ID, {
              type: AccountType.BANK,
              symbol: "R$",
            }),
            source,
          },
        })
      ).rejects.toThrow(
        typeof bankId === "string"
          ? "Bank not found"
          : "Availability account ownership or bank binding mismatch"
      )
      expect(await getAccount(ACCOUNT_BANK_ID)).toMatchObject({ balance: 1000 })
      for (const collection of [
        "financial_records",
        "availability_accounts_master",
        "movement_bank",
      ]) {
        expect(await db.collection(collection).countDocuments()).toBe(0)
      }
    }
  })

  it("registers an outgo financial record without a cost center and with a decimal amount", async () => {
    await createFinancialRecord({
      financialRecordId: "urn:financialRecord:outgo-1",
      amount: 150.75,
      financialConcept: buildConcept({ type: ConceptType.OUTGO }),
      financialRecordType: FinancialRecordType.OUTGO,
    })

    expect(await getAccount(ACCOUNT_BANK_ID)).toMatchObject({
      balance: 849.25,
    })
    expect(
      await getMaster(ACCOUNT_BANK_ID, { year: 2026, month: 10 })
    ).toMatchObject({
      totalInput: 0,
      totalOutput: 150.75,
    })
    expect(await db.collection("cost_centers_master").countDocuments()).toBe(0)
  })

  it("records a purchase with a bank account atomically with its financial record", async () => {
    const concept = buildConcept({
      financialConceptId: "concept-purchase",
      type: ConceptType.PURCHASE,
      statementCategory: StatementCategory.OPEX,
    })
    await db.collection("financial_concepts").insertOne(concept.toPrimitives())

    await new RecordPurchase(
      PurchaseMongoRepository.getInstance(),
      AvailabilityAccountMongoRepository.getInstance(),
      FinancialConfigurationMongoRepository.getInstance(),
      FinancialConceptMongoRepository.getInstance(),
      createStandardUseCase(),
      FinanceRecordMongoRepository.getInstance()
    ).execute({
      churchId: CHURCH_ID,
      financialConceptId: "concept-purchase",
      purchaseDate: "2026-10-15",
      total: 300,
      tax: 0,
      description: "Purchase",
      invoice: "voucher-key",
      items: [{ quantity: 1, price: 300, name: "Item" }],
      availabilityAccountId: ACCOUNT_BANK_ID,
      costCenterId: COST_CENTER_ID,
      createdBy: "user-1",
    })

    expect(await db.collection("purchases").countDocuments()).toBe(1)
    expect(await db.collection("financial_records").countDocuments()).toBe(1)
    expect(await getAccount(ACCOUNT_BANK_ID)).toMatchObject({ balance: 700 })
    expect(
      await getCostCenterMaster(COST_CENTER_ID, { year: 2026, month: 10 })
    ).toMatchObject({
      total: 300,
    })
    expect(await db.collection("movement_bank").countDocuments()).toBe(1)
  })

  it("records a cash purchase with realized status and no bank movement", async () => {
    const concept = buildConcept({
      financialConceptId: "concept-purchase",
      type: ConceptType.PURCHASE,
      statementCategory: StatementCategory.OPEX,
    })
    await db.collection("financial_concepts").insertOne(concept.toPrimitives())

    await new RecordPurchase(
      PurchaseMongoRepository.getInstance(),
      AvailabilityAccountMongoRepository.getInstance(),
      FinancialConfigurationMongoRepository.getInstance(),
      FinancialConceptMongoRepository.getInstance(),
      createStandardUseCase(),
      FinanceRecordMongoRepository.getInstance()
    ).execute({
      churchId: CHURCH_ID,
      financialConceptId: "concept-purchase",
      purchaseDate: "2026-10-15",
      total: 125,
      tax: 0,
      description: "Cash purchase",
      invoice: "voucher-key",
      items: [{ quantity: 1, price: 125, name: "Item" }],
      availabilityAccountId: ACCOUNT_CASH_ID,
      costCenterId: COST_CENTER_ID,
      createdBy: "user-1",
    })

    const record = await db.collection("financial_records").findOne({})
    expect(record?.status).toBe(FinancialRecordStatus.RECONCILED)
    expect(await getAccount(ACCOUNT_CASH_ID)).toMatchObject({ balance: 875 })
    expect(await db.collection("movement_bank").countDocuments()).toBe(0)
    expect(
      await getCostCenterMaster(COST_CENTER_ID, { year: 2026, month: 10 })
    ).toMatchObject({
      total: 125,
    })
  })

  it("registers an automatic Telegram purchase with one financial effect", async () => {
    await seedPurchaseConcept()
    const registration = createTelegramPurchaseRegistration()

    const result = await registration.service.execute(
      telegramPurchaseInput(
        "telegram-automatic-integration",
        telegramPurchaseResponse("MATCHED")
      )
    )

    expect(result.currencySymbol).toBe("R$")
    expect(await db.collection("purchases").countDocuments()).toBe(1)
    expect(await db.collection("financial_records").countDocuments()).toBe(1)
    expect(await db.collection("movement_bank").countDocuments()).toBe(1)
    expect(await getAccount(ACCOUNT_BANK_ID)).toMatchObject({ balance: 914.08 })
    expect(
      await getMaster(ACCOUNT_BANK_ID, { year: 2026, month: 10 })
    ).toMatchObject({ totalOutput: 85.92 })
    expect(
      await getCostCenterMaster(COST_CENTER_ID, { year: 2026, month: 10 })
    ).toMatchObject({ total: 85.92 })
    expect(
      await db.collection("purchases").findOne({
        purchaseId: result.purchase.getPurchaseId(),
      })
    ).toMatchObject({ invoice: "telegram/invoice-1.pdf" })
  })

  it("registers a manual Telegram concept continuation and preserves net item totals", async () => {
    await seedPurchaseConcept()
    const registration = createTelegramPurchaseRegistration()

    await registration.service.execute(
      telegramPurchaseInput(
        "telegram-manual-integration",
        telegramPurchaseResponse("UNDEFINED"),
        "concept-purchase"
      )
    )

    const purchase = await db.collection("purchases").findOne({})
    const financialRecord = await db.collection("financial_records").findOne({})
    expect(purchase?.items).toEqual([
      { name: "Product", quantity: 48, price: 1.89, total: 85.92 },
    ])
    expect(purchase?.invoice).toBe("telegram/invoice-1.pdf")
    expect(financialRecord?.amount).toBe(85.92)
    expect(await getAccount(ACCOUNT_BANK_ID)).toMatchObject({ balance: 914.08 })
    expect(await db.collection("movement_bank").countDocuments()).toBe(1)
  })

  it("keeps one Telegram purchase and one financial effect across concurrent registrations", async () => {
    await seedPurchaseConcept()
    const registration = createTelegramPurchaseRegistration()
    const input = telegramPurchaseInput(
      "telegram-concurrent-integration",
      telegramPurchaseResponse("MATCHED")
    )

    await Promise.all(
      Array.from({ length: 10 }, () => registration.service.execute(input))
    )

    expect(await db.collection("purchases").countDocuments()).toBe(1)
    expect(await db.collection("financial_records").countDocuments()).toBe(1)
    expect(await db.collection("movement_bank").countDocuments()).toBe(1)
    expect(await getAccount(ACCOUNT_BANK_ID)).toMatchObject({ balance: 914.08 })
    expect(
      await getMaster(ACCOUNT_BANK_ID, { year: 2026, month: 10 })
    ).toMatchObject({ totalOutput: 85.92 })
    expect(
      await getCostCenterMaster(COST_CENTER_ID, { year: 2026, month: 10 })
    ).toMatchObject({ total: 85.92 })
    const storedInvoices = await Promise.all(
      registration.receiptStorage.store.mock.results.map(
        (result) => result.value
      )
    )
    const winner = await db.collection("purchases").findOne({})
    const winnerInvoice = winner?.invoice
    const deletedInvoices = registration.storage.deleteFile.mock.calls.map(
      ([invoice]) => invoice
    )

    expect(registration.receiptStorage.store.mock.calls.length).toBeGreaterThan(
      1
    )
    expect(new Set(storedInvoices).size).toBe(storedInvoices.length)
    expect(winnerInvoice).toBeDefined()
    expect(storedInvoices).toContain(winnerInvoice)
    expect(deletedInvoices).not.toContain(winnerInvoice)
    expect(
      deletedInvoices.every((invoice) => storedInvoices.includes(invoice))
    ).toBe(true)
    expect(new Set(deletedInvoices).size).toBe(deletedInvoices.length)

    const uploadsBeforeRetry =
      registration.receiptStorage.store.mock.calls.length
    await registration.service.execute(input)
    expect(registration.receiptStorage.store).toHaveBeenCalledTimes(
      uploadsBeforeRetry
    )
    expect(await db.collection("purchases").countDocuments()).toBe(1)
  })

  it("returns the confirmed purchase on sequential Assistance retries", async () => {
    await seedPurchaseConcept()
    await seedAccount("account-idempotent", {
      accountType: AccountType.BANK,
      balance: 10000,
      symbol: "R$",
      bankId: BANK_ID,
    })

    const request = purchaseRequest()
    const useCase = createPurchaseUseCase()
    const first = await useCase.execute(request)
    const retry = await useCase.execute(request)

    expect(retry.getPurchaseId()).toBe(first.getPurchaseId())
    expect(await db.collection("purchases").countDocuments()).toBe(1)
    expect(await db.collection("financial_records").countDocuments()).toBe(1)
    expect(await db.collection("movement_bank").countDocuments()).toBe(1)
    expect(await getAccount("account-idempotent")).toMatchObject({
      balance: 9500,
    })
    expect(
      await getMaster("account-idempotent", { year: 2026, month: 10 })
    ).toMatchObject({ totalOutput: 500 })
    expect(
      await getCostCenterMaster(COST_CENTER_ID, { year: 2026, month: 10 })
    ).toMatchObject({ total: 500 })
  })

  it("preserves item net totals and uses the purchase total for finance", async () => {
    await seedPurchaseConcept()
    await seedAccount("account-idempotent", {
      accountType: AccountType.BANK,
      balance: 10000,
      symbol: "R$",
      bankId: BANK_ID,
    })

    const request = purchaseRequest({
      total: 85.92,
      tax: 7.5,
      items: [{ name: "Produto", quantity: 48, price: 1.89, total: 85.92 }],
    })
    const purchase = await createPurchaseUseCase().execute(request)
    const stored = await db.collection("purchases").findOne({
      purchaseId: purchase.getPurchaseId(),
    })
    const financialRecord = await db.collection("financial_records").findOne({
      "reference.entityId": purchase.getPurchaseId(),
    })

    expect(stored?.items).toEqual([
      { name: "Produto", quantity: 48, price: 1.89, total: 85.92 },
    ])
    expect(financialRecord?.amount).toBe(85.92)
    expect(financialRecord?.amount).not.toBe(85.92 + 7.5)
  })

  it("makes a changed item net total conflict with the same Assistance identity", async () => {
    await seedPurchaseConcept()
    await seedAccount("account-idempotent", {
      accountType: AccountType.BANK,
      balance: 10000,
      symbol: "R$",
      bankId: BANK_ID,
    })

    const request = purchaseRequest({
      total: 85.92,
      items: [{ name: "Produto", quantity: 48, price: 1.89, total: 85.92 }],
    })
    const useCase = createPurchaseUseCase()
    const first = await useCase.execute(request)
    const retry = await useCase.execute({
      ...request,
      items: [{ name: "Produto", quantity: 48, price: 1.89, total: 85.92 }],
    })

    expect(retry.getPurchaseId()).toBe(first.getPurchaseId())
    await expect(
      useCase.execute({
        ...request,
        items: [{ name: "Produto", quantity: 48, price: 1.89, total: 85.93 }],
      })
    ).rejects.toThrow("Purchase operation identity")
    expect(await db.collection("purchases").countDocuments()).toBe(1)
    expect(await db.collection("financial_records").countDocuments()).toBe(1)
  })

  it("rejects a retry while the linked financial record is void", async () => {
    await seedPurchaseConcept()
    await seedAccount("account-idempotent", {
      accountType: AccountType.BANK,
      balance: 10000,
      symbol: "R$",
      bankId: BANK_ID,
    })

    const request = purchaseRequest({ sessionId: "assistance-session-void" })
    const purchase = await createPurchaseUseCase().execute(request)
    const financialRecord = await db.collection("financial_records").findOne({
      "reference.entityId": purchase.getPurchaseId(),
    })
    await db
      .collection("financial_records")
      .updateOne(
        { _id: financialRecord?._id },
        { $set: { status: FinancialRecordStatus.VOID } }
      )

    await expect(createPurchaseUseCase().execute(request)).rejects.toThrow(
      "void financial record"
    )
    expect(await db.collection("purchases").countDocuments()).toBe(1)
    expect(await db.collection("financial_records").countDocuments()).toBe(1)
  })

  it("rejects a retry after a void purchase was physically removed", async () => {
    await seedPurchaseConcept()
    await seedAccount("account-idempotent", {
      accountType: AccountType.BANK,
      balance: 10000,
      symbol: "R$",
      bankId: BANK_ID,
    })

    const request = purchaseRequest({
      sessionId: "assistance-session-deleted-void",
    })
    const purchase = await createPurchaseUseCase().execute(request)
    const financialRecord = await db.collection("financial_records").findOne({
      "reference.entityId": purchase.getPurchaseId(),
    })
    await db
      .collection("financial_records")
      .updateOne(
        { _id: financialRecord?._id },
        { $set: { status: FinancialRecordStatus.VOID } }
      )
    await db.collection("purchases").deleteOne({
      purchaseId: purchase.getPurchaseId(),
    })

    await expect(createPurchaseUseCase().execute(request)).rejects.toThrow(
      "financial record but no purchase"
    )
    expect(await db.collection("purchases").countDocuments()).toBe(0)
    expect(await db.collection("financial_records").countDocuments()).toBe(1)
  })

  it("rejects an orphan financial record without a purchase", async () => {
    await seedPurchaseConcept()
    await seedAccount("account-idempotent", {
      accountType: AccountType.BANK,
      balance: 10000,
      symbol: "R$",
      bankId: BANK_ID,
    })

    const request = purchaseRequest({ sessionId: "assistance-session-orphan" })
    const purchaseId = Purchase.deterministicPurchaseId(
      CHURCH_ID,
      request.sessionId
    )
    await createFinancialRecord({
      financialRecordId: "urn:financialRecord:orphan-purchase",
      churchId: CHURCH_ID,
      amount: request.total,
      date: request.purchaseDate,
      financialRecordType: FinancialRecordType.OUTGO,
      status: FinancialRecordStatus.CLEARED,
      financialConcept: buildConcept({
        financialConceptId: request.financialConceptId,
        type: ConceptType.PURCHASE,
        statementCategory: StatementCategory.OPEX,
      }),
      availabilityAccount: accountFrom("account-idempotent", {
        type: AccountType.BANK,
        symbol: "R$",
        bankId: BANK_ID,
      }),
      costCenter: {
        costCenterId: COST_CENTER_ID,
        churchId: CHURCH_ID,
        name: "Cost Center",
      } as never,
      voucher: request.invoice,
      description: request.description,
      reference: { type: Purchase.name, entityId: purchaseId },
    })

    await expect(createPurchaseUseCase().execute(request)).rejects.toThrow(
      "financial record but no purchase"
    )
    expect(await db.collection("purchases").countDocuments()).toBe(0)
    expect(await db.collection("financial_records").countDocuments()).toBe(1)
  })

  it("rejects an existing purchase without its financial record", async () => {
    await seedPurchaseConcept()
    await seedAccount("account-idempotent", {
      accountType: AccountType.BANK,
      balance: 10000,
      symbol: "R$",
      bankId: BANK_ID,
    })

    const request = purchaseRequest({ sessionId: "assistance-session-missing" })
    const purchase = await createPurchaseUseCase().execute(request)
    await db.collection("financial_records").deleteMany({
      "reference.entityId": purchase.getPurchaseId(),
    })

    await expect(createPurchaseUseCase().execute(request)).rejects.toThrow(
      "exactly one financial record"
    )
    expect(await db.collection("purchases").countDocuments()).toBe(1)
    expect(await db.collection("financial_records").countDocuments()).toBe(0)
  })

  it("rejects an existing purchase with multiple financial records", async () => {
    await seedPurchaseConcept()
    await seedAccount("account-idempotent", {
      accountType: AccountType.BANK,
      balance: 10000,
      symbol: "R$",
      bankId: BANK_ID,
    })

    const request = purchaseRequest({
      sessionId: "assistance-session-multiple-records",
    })
    const purchase = await createPurchaseUseCase().execute(request)
    const original = await db.collection("financial_records").findOne({
      "reference.entityId": purchase.getPurchaseId(),
    })
    const duplicate = { ...original }
    delete duplicate._id
    duplicate.financialRecordId = "urn:financialRecord:duplicate-purchase"
    await db.collection("financial_records").insertOne(duplicate)

    await expect(createPurchaseUseCase().execute(request)).rejects.toThrow(
      "exactly one financial record"
    )
    expect(await db.collection("purchases").countDocuments()).toBe(1)
    expect(
      await db.collection("financial_records").countDocuments({
        "reference.entityId": purchase.getPurchaseId(),
      })
    ).toBe(2)
  })

  it("accepts a retry after the purchase is reconciled", async () => {
    await seedPurchaseConcept()
    await seedAccount("account-idempotent", {
      accountType: AccountType.BANK,
      balance: 10000,
      symbol: "R$",
      bankId: BANK_ID,
    })

    const request = purchaseRequest({
      sessionId: "assistance-session-reconciled",
    })
    const purchase = await createPurchaseUseCase().execute(request)
    await db
      .collection("financial_records")
      .updateOne(
        { "reference.entityId": purchase.getPurchaseId() },
        { $set: { status: FinancialRecordStatus.RECONCILED } }
      )

    const retry = await createPurchaseUseCase().execute(request)
    expect(retry.getPurchaseId()).toBe(purchase.getPurchaseId())
    expect(await db.collection("purchases").countDocuments()).toBe(1)
    expect(await db.collection("financial_records").countDocuments()).toBe(1)
  })

  it("keeps one purchase and one financial effect for ten concurrent retries", async () => {
    await seedPurchaseConcept()
    await seedAccount("account-idempotent", {
      accountType: AccountType.BANK,
      balance: 10000,
      symbol: "R$",
      bankId: BANK_ID,
    })

    const request = purchaseRequest({
      sessionId: "assistance-session-concurrent",
    })
    const results = await Promise.all(
      Array.from({ length: 10 }, () => createPurchaseUseCase().execute(request))
    )

    expect(
      new Set(results.map((purchase) => purchase.getPurchaseId())).size
    ).toBe(1)
    expect(await db.collection("purchases").countDocuments()).toBe(1)
    expect(await db.collection("financial_records").countDocuments()).toBe(1)
    expect(await db.collection("movement_bank").countDocuments()).toBe(1)
    expect(await getAccount("account-idempotent")).toMatchObject({
      balance: 9500,
    })
    expect(
      await getMaster("account-idempotent", { year: 2026, month: 10 })
    ).toMatchObject({ totalOutput: 500 })
    expect(
      await getCostCenterMaster(COST_CENTER_ID, { year: 2026, month: 10 })
    ).toMatchObject({ total: 500 })
  })

  it("rejects a reused Assistance identity with different financial data", async () => {
    await seedPurchaseConcept()
    await seedAccount("account-idempotent", {
      accountType: AccountType.BANK,
      balance: 10000,
      symbol: "R$",
      bankId: BANK_ID,
    })

    const request = purchaseRequest()
    const useCase = createPurchaseUseCase()
    await useCase.execute(request)

    await expect(
      useCase.execute(purchaseRequest({ total: 501 }))
    ).rejects.toThrow("Purchase operation identity")

    expect(await db.collection("purchases").countDocuments()).toBe(1)
    expect(await db.collection("financial_records").countDocuments()).toBe(1)
    expect(await getAccount("account-idempotent")).toMatchObject({
      balance: 9500,
    })
  })

  it("rolls back a purchase when financial record creation fails and allows retry", async () => {
    await seedPurchaseConcept()
    await seedAccount("account-idempotent", {
      accountType: AccountType.BANK,
      balance: 10000,
      symbol: "R$",
      bankId: BANK_ID,
    })

    const request = purchaseRequest({
      sessionId: "assistance-session-rollback",
    })
    const failingCreateFinancialRecord = {
      execute: async () => {
        throw new Error("financial record failure")
      },
    }

    await expect(
      createPurchaseUseCase(failingCreateFinancialRecord).execute(request)
    ).rejects.toThrow("financial record failure")
    expect(await db.collection("purchases").countDocuments()).toBe(0)
    expect(await db.collection("financial_records").countDocuments()).toBe(0)

    const purchase = await createPurchaseUseCase().execute(request)
    expect(purchase.getPurchaseId()).toBe(
      Purchase.deterministicPurchaseId(CHURCH_ID, "assistance-session-rollback")
    )
    expect(await db.collection("purchases").countDocuments()).toBe(1)
  })

  it("keeps the same session independent between churches", async () => {
    const secondChurchId = "church-2"
    const secondAccountId = "account-idempotent-2"
    const secondCostCenterId = "cost-center-2"

    await seedStandardMonths(secondChurchId)
    await db.collection("churches").insertOne({
      churchId: secondChurchId,
      name: "Second Church",
      costCenters: [
        {
          costCenterId: secondCostCenterId,
          name: "Second Cost Center",
          churchId: secondChurchId,
          active: true,
          category: "ESPECIAL_PROJECT",
          description: "",
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
          responsible: {
            memberId: "member-2",
            name: "Responsible",
            email: "r2@example.com",
            phone: "555",
          },
        },
      ],
      banks: [
        {
          bankId: "bank-2",
          churchId: secondChurchId,
          name: "Second Bank",
          tag: "BANK",
          active: true,
          accountType: "CHECKING",
          addressInstancePayment: "",
          bankInstruction: "",
        },
      ],
    })
    await db.collection("availability_accounts").insertOne({
      churchId: secondChurchId,
      availabilityAccountId: secondAccountId,
      accountName: secondAccountId,
      balance: 10000,
      active: true,
      accountType: AccountType.BANK,
      lastUpdate: new Date("2026-01-01T00:00:00.000Z"),
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      source: { bankId: "bank-2" },
      symbol: "R$",
    })
    await seedPurchaseConcept()
    await db.collection("financial_concepts").insertOne(
      buildConcept({
        financialConceptId: "concept-purchase-2",
        churchId: secondChurchId,
        type: ConceptType.PURCHASE,
        statementCategory: StatementCategory.OPEX,
      }).toPrimitives()
    )
    await seedAccount("account-idempotent", {
      accountType: AccountType.BANK,
      balance: 10000,
      symbol: "R$",
      bankId: BANK_ID,
    })

    const firstRequest = purchaseRequest({ sessionId: "same-session" })
    const secondRequest = {
      ...firstRequest,
      churchId: secondChurchId,
      financialConceptId: "concept-purchase-2",
      availabilityAccountId: secondAccountId,
      costCenterId: secondCostCenterId,
    }

    const first = await createPurchaseUseCase().execute(firstRequest)
    const second = await createPurchaseUseCase().execute(secondRequest)

    expect(second.getPurchaseId()).not.toBe(first.getPurchaseId())
    expect(await db.collection("purchases").countDocuments()).toBe(2)
    expect(await db.collection("financial_records").countDocuments()).toBe(2)
    expect(await getAccount("account-idempotent")).toMatchObject({
      balance: 9500,
    })
    expect(
      await db.collection("availability_accounts").findOne({
        churchId: secondChurchId,
        availabilityAccountId: secondAccountId,
      })
    ).toMatchObject({ balance: 9500 })
  })

  it("moves balances between accounts in a single internal transfer transaction", async () => {
    const transferConcept = buildConcept({
      financialConceptId: "concept-transfer",
      name: "Transferencia Interna",
      tag: "TRANSFER_INTERNAL",
    })
    await db
      .collection("financial_concepts")
      .insertOne(transferConcept.toPrimitives())

    const result = await new CreateInternalTransfer(
      FinancialYearMongoRepository.getInstance(),
      FinanceRecordMongoRepository.getInstance(),
      AvailabilityAccountMongoRepository.getInstance(),
      FinancialConceptMongoRepository.getInstance(),
      new ApplyFinancialRecordEffects(
        AvailabilityAccountMongoRepository.getInstance(),
        AvailabilityAccountMasterMongoRepository.getInstance(),
        FinancialConfigurationMongoRepository.getInstance(),
        CostCenterMasterMongoRepository.getInstance(),
        MovementBankMongoRepository.getInstance(),
        BankMongoRepository.getInstance()
      )
    ).execute({
      churchId: CHURCH_ID,
      fromAvailabilityAccountId: ACCOUNT_BANK_ID,
      toAvailabilityAccountId: ACCOUNT_CASH_ID,
      amount: 250,
      date: new Date("2026-10-15T00:00:00.000Z"),
      createdBy: "user-1",
    })

    expect(result.transferId).toBeDefined()
    expect(await getAccount(ACCOUNT_BANK_ID)).toMatchObject({ balance: 750 })
    expect(await getAccount(ACCOUNT_CASH_ID)).toMatchObject({ balance: 1250 })
    expect(
      await getMaster(ACCOUNT_BANK_ID, { year: 2026, month: 10 })
    ).toMatchObject({
      totalOutput: 250,
    })
    expect(
      await getMaster(ACCOUNT_CASH_ID, { year: 2026, month: 10 })
    ).toMatchObject({
      totalInput: 250,
    })
    expect(await db.collection("financial_records").countDocuments()).toBe(2)
    expect(await db.collection("movement_bank").countDocuments()).toBe(1)
  })

  it("rolls back both transfer legs when the destination bank source is unavailable to the church", async () => {
    const otherBank = await seedBankFromAnotherChurch()
    await db
      .collection("financial_concepts")
      .insertOne(
        buildConcept({
          financialConceptId: "concept-transfer",
          tag: "TRANSFER_INTERNAL",
        }).toPrimitives()
      )
    await db
      .collection("availability_accounts")
      .updateOne(
        { availabilityAccountId: ACCOUNT_CASH_ID },
        {
          $set: {
            accountType: AccountType.BANK,
            source: { bankId: otherBank },
          },
        }
      )
    const transfer = new CreateInternalTransfer(
      FinancialYearMongoRepository.getInstance(),
      FinanceRecordMongoRepository.getInstance(),
      AvailabilityAccountMongoRepository.getInstance(),
      FinancialConceptMongoRepository.getInstance(),
      new ApplyFinancialRecordEffects(
        AvailabilityAccountMongoRepository.getInstance(),
        AvailabilityAccountMasterMongoRepository.getInstance(),
        FinancialConfigurationMongoRepository.getInstance(),
        CostCenterMasterMongoRepository.getInstance(),
        MovementBankMongoRepository.getInstance(),
        BankMongoRepository.getInstance()
      )
    )
    await expect(
      transfer.execute({
        churchId: CHURCH_ID,
        fromAvailabilityAccountId: ACCOUNT_BANK_ID,
        toAvailabilityAccountId: ACCOUNT_CASH_ID,
        amount: 250,
        date: new Date("2026-10-15T00:00:00.000Z"),
        createdBy: "user-1",
      })
    ).rejects.toThrow("Bank not found")
    expect(await getAccount(ACCOUNT_BANK_ID)).toMatchObject({ balance: 1000 })
    expect(await getAccount(ACCOUNT_CASH_ID)).toMatchObject({ balance: 1000 })
    for (const collection of [
      "financial_records",
      "availability_accounts_master",
      "movement_bank",
    ]) {
      expect(await db.collection(collection).countDocuments()).toBe(0)
    }
  })

  it("reverses an internal transfer in one transaction and is idempotent on re-execution", async () => {
    const transferConcept = buildConcept({
      financialConceptId: "concept-transfer",
      name: "Transferencia Interna",
      tag: "TRANSFER_INTERNAL",
      type: ConceptType.OUTGO,
      statementCategory: StatementCategory.OTHER,
    })
    await db
      .collection("financial_concepts")
      .insertOne(transferConcept.toPrimitives())
    const transfer = await new CreateInternalTransfer(
      FinancialYearMongoRepository.getInstance(),
      FinanceRecordMongoRepository.getInstance(),
      AvailabilityAccountMongoRepository.getInstance(),
      FinancialConceptMongoRepository.getInstance(),
      new ApplyFinancialRecordEffects(
        AvailabilityAccountMongoRepository.getInstance(),
        AvailabilityAccountMasterMongoRepository.getInstance(),
        FinancialConfigurationMongoRepository.getInstance(),
        CostCenterMasterMongoRepository.getInstance(),
        MovementBankMongoRepository.getInstance(),
        BankMongoRepository.getInstance()
      )
    ).execute({
      churchId: CHURCH_ID,
      fromAvailabilityAccountId: ACCOUNT_BANK_ID,
      toAvailabilityAccountId: ACCOUNT_CASH_ID,
      amount: 100,
      date: new Date("2026-10-15T00:00:00.000Z"),
      createdBy: "user-1",
    })

    const queueService = { dispatch: jest.fn() } as unknown as IQueueService
    await new ReverseInternalTransfer(
      FinancialYearMongoRepository.getInstance(),
      FinanceRecordMongoRepository.getInstance(),
      AvailabilityAccountMongoRepository.getInstance(),
      queueService,
      { one: jest.fn(), upsert: jest.fn() } as never,
      new ApplyFinancialRecordEffects(
        AvailabilityAccountMongoRepository.getInstance(),
        AvailabilityAccountMasterMongoRepository.getInstance(),
        FinancialConfigurationMongoRepository.getInstance(),
        CostCenterMasterMongoRepository.getInstance(),
        MovementBankMongoRepository.getInstance(),
        BankMongoRepository.getInstance()
      )
    ).execute({
      churchId: CHURCH_ID,
      transferId: transfer.transferId,
      createdBy: "user-1",
    })

    expect(await getAccount(ACCOUNT_BANK_ID)).toMatchObject({ balance: 1000 })
    expect(await getAccount(ACCOUNT_CASH_ID)).toMatchObject({ balance: 1000 })
    expect(
      await db.collection("financial_records").countDocuments({
        status: FinancialRecordStatus.VOID,
      })
    ).toBeGreaterThanOrEqual(2)
  })

  it("cancels a financial record with its reversal effects inside the same transaction and is idempotent", async () => {
    await createFinancialRecord({
      financialRecordId: "urn:financialRecord:outgo-cancel",
      amount: 100,
      financialConcept: buildConcept({ type: ConceptType.OUTGO }),
      financialRecordType: FinancialRecordType.OUTGO,
      costCenter: {
        costCenterId: COST_CENTER_ID,
        churchId: CHURCH_ID,
        name: "Cost Center",
      } as never,
      date: new Date("2026-10-15T00:00:00.000Z"),
    })

    const effects = new ApplyFinancialRecordEffects(
      AvailabilityAccountMongoRepository.getInstance(),
      AvailabilityAccountMasterMongoRepository.getInstance(),
      FinancialConfigurationMongoRepository.getInstance(),
      CostCenterMasterMongoRepository.getInstance(),
      MovementBankMongoRepository.getInstance(),
      BankMongoRepository.getInstance()
    )
    const cancel = new CancelFinancialRecord(
      FinancialYearMongoRepository.getInstance(),
      FinanceRecordMongoRepository.getInstance(),
      AvailabilityAccountMongoRepository.getInstance(),
      { dispatch: jest.fn() } as unknown as IQueueService,
      { one: jest.fn(), upsert: jest.fn() } as never,
      effects
    )

    await cancel.execute({
      financialRecordId: "urn:financialRecord:outgo-cancel",
      churchId: CHURCH_ID,
      createdBy: "user-1",
    })
    await cancel.execute({
      financialRecordId: "urn:financialRecord:outgo-cancel",
      churchId: CHURCH_ID,
      createdBy: "user-1",
    })

    expect(await getAccount(ACCOUNT_BANK_ID)).toMatchObject({ balance: 1000 })
    expect(
      await getCostCenterMaster(COST_CENTER_ID, { year: 2026, month: 10 })
    ).toMatchObject({
      total: 100,
    })
    expect(
      await db.collection("financial_records").countDocuments({
        type: FinancialRecordType.REVERSAL,
      })
    ).toBe(1)
    expect(
      await db.collection("financial_records").countDocuments({
        financialRecordId: "urn:financialRecord:outgo-cancel",
        status: FinancialRecordStatus.VOID,
      })
    ).toBe(1)
  })

  it("cancels a manual received CASH income without recording a reconciliation", async () => {
    const original = await createFinancialRecord({
      availabilityAccount: accountFrom(ACCOUNT_CASH_ID, {
        type: AccountType.CASH,
        symbol: "R$",
      }),
    })
    expect(original.getStatus()).toBe(FinancialRecordStatus.CLEARED)
    expect(original.getClearedAt()).toBeInstanceOf(Date)
    expect(original.getReconciledAt()).toBeUndefined()
    expect(await getAccount(ACCOUNT_CASH_ID)).toMatchObject({ balance: 1100 })

    const effects = new ApplyFinancialRecordEffects(
      AvailabilityAccountMongoRepository.getInstance(),
      AvailabilityAccountMasterMongoRepository.getInstance(),
      FinancialConfigurationMongoRepository.getInstance(),
      CostCenterMasterMongoRepository.getInstance(),
      MovementBankMongoRepository.getInstance(),
      BankMongoRepository.getInstance()
    )
    const cancel = new CancelFinancialRecord(
      FinancialYearMongoRepository.getInstance(),
      FinanceRecordMongoRepository.getInstance(),
      AvailabilityAccountMongoRepository.getInstance(),
      { dispatch: jest.fn() } as unknown as IQueueService,
      { one: jest.fn(), upsert: jest.fn() } as never,
      effects
    )
    await cancel.execute({
      financialRecordId: original.getFinancialRecordId(),
      churchId: CHURCH_ID,
      createdBy: "user-1",
    })

    const persisted = await FinanceRecordMongoRepository.getInstance().one({
      financialRecordId: original.getFinancialRecordId(),
      churchId: CHURCH_ID,
    })
    expect(persisted?.getStatus()).toBe(FinancialRecordStatus.VOID)
    expect(persisted?.getClearedAt()).toEqual(original.getClearedAt())
    expect(persisted?.getReconciledAt()).toBeUndefined()
    const reversal = await db.collection("financial_records").findOne({
      churchId: CHURCH_ID,
      type: FinancialRecordType.REVERSAL,
    })
    expect(reversal).toMatchObject({
      status: FinancialRecordStatus.VOID,
      amount: -100,
    })
    expect(reversal?.clearedAt).toBeUndefined()
    expect(reversal?.reconciledAt).toBeUndefined()
    expect(await getAccount(ACCOUNT_CASH_ID)).toMatchObject({ balance: 1000 })
  })

  it("preserves the original record and its effects if cancellation's bank is not owned", async () => {
    await createFinancialRecord({ amount: 100 })
    const otherBank = await seedBankFromAnotherChurch()
    await db
      .collection("availability_accounts")
      .updateOne(
        { availabilityAccountId: ACCOUNT_BANK_ID },
        { $set: { source: { bankId: otherBank } } }
      )
    const queue = { dispatch: jest.fn() }
    const cancel = new CancelFinancialRecord(
      FinancialYearMongoRepository.getInstance(),
      FinanceRecordMongoRepository.getInstance(),
      AvailabilityAccountMongoRepository.getInstance(),
      queue as unknown as IQueueService,
      { one: jest.fn(), upsert: jest.fn() } as never,
      new ApplyFinancialRecordEffects(
        AvailabilityAccountMongoRepository.getInstance(),
        AvailabilityAccountMasterMongoRepository.getInstance(),
        FinancialConfigurationMongoRepository.getInstance(),
        CostCenterMasterMongoRepository.getInstance(),
        MovementBankMongoRepository.getInstance(),
        BankMongoRepository.getInstance()
      )
    )
    await expect(
      cancel.execute({
        financialRecordId: "urn:financialRecord:record-1",
        churchId: CHURCH_ID,
        createdBy: "user-1",
      })
    ).rejects.toThrow("Bank not found")
    expect(await getAccount(ACCOUNT_BANK_ID)).toMatchObject({ balance: 1100 })
    expect(await db.collection("financial_records").countDocuments()).toBe(1)
    expect(await db.collection("financial_records").findOne({})).toMatchObject({
      financialRecordId: "urn:financialRecord:record-1",
      status: FinancialRecordStatus.CLEARED,
    })
    expect(
      await db.collection("availability_accounts_master").countDocuments()
    ).toBe(1)
    expect(
      await getMaster(ACCOUNT_BANK_ID, { year: 2026, month: 10 })
    ).toMatchObject({
      totalInput: 100,
      totalOutput: 0,
    })
    expect(await db.collection("movement_bank").countDocuments()).toBe(1)
    expect(await db.collection("movement_bank").findOne({})).toMatchObject({
      churchId: CHURCH_ID,
      bankId: BANK_ID,
      amount: 100,
    })
    expect(queue.dispatch).not.toHaveBeenCalled()
  })

  it("settles an account payable and its financial record atomically", async () => {
    await db.collection("financial_concepts").insertOne(
      buildConcept({
        financialConceptId: "concept-payable",
        name: "Accounts to Pay",
        tag: "Accounts to Pay",
        type: ConceptType.OUTGO,
        statementCategory: StatementCategory.OPEX,
      }).toPrimitives()
    )
    await db.collection("accounts_payable").insertOne({
      accountPayableId: "payable-1",
      churchId: CHURCH_ID,
      description: "Factura",
      amountTotal: 100,
      amountPaid: 0,
      amountPending: 100,
      status: "PENDING",
      installments: [
        {
          installmentId: "installment-1",
          amount: 100,
          amountPaid: 0,
          amountPending: 100,
          dueDate: new Date("2026-10-31T00:00:00.000Z"),
          status: "PENDING",
        },
      ],
      supplier: {
        supplierId: "supplier-1",
        supplierType: "SUPPLIER",
        supplierDNI: "123",
        name: "Supplier",
        phone: "555",
      },
      taxes: [],
      taxAmountTotal: 0,
      taxMetadata: { status: "EXEMPT", taxExempt: true },
      taxDocument: {
        type: "INVOICE",
        date: new Date("2026-10-01T00:00:00.000Z"),
      },
      createdBy: "user-1",
      symbol: "R$",
      createdAt: new Date("2026-10-01T00:00:00.000Z"),
      updatedAt: new Date("2026-10-01T00:00:00.000Z"),
    })

    const queue = { dispatch: jest.fn() } as unknown as IQueueService
    await new PayAccountPayable(
      AvailabilityAccountMongoRepository.getInstance(),
      AccountsPayableMongoRepository.getInstance(),
      queue,
      FinancialConceptMongoRepository.getInstance(),
      FinancialConfigurationMongoRepository.getInstance(),
      createStandardUseCase()
    ).execute({
      accountPayableId: "payable-1",
      costCenterId: COST_CENTER_ID,
      installmentId: "installment-1",
      installmentIds: ["installment-1"],
      availabilityAccountId: ACCOUNT_BANK_ID,
      amount: AmountValue.create(100),
      createdBy: "user-1",
    })

    const payable = await db.collection("accounts_payable").findOne({
      accountPayableId: "payable-1",
    })
    expect(payable?.status).toBe("PAID")
    expect(await db.collection("financial_records").countDocuments()).toBe(1)
    expect(await getAccount(ACCOUNT_BANK_ID)).toMatchObject({ balance: 900 })
    const now = new Date()
    expect(
      await getCostCenterMaster(COST_CENTER_ID, {
        year: now.getUTCFullYear(),
        month: now.getUTCMonth() + 1,
      })
    ).toMatchObject({
      total: 100,
    })
    expect(queue.dispatch).toHaveBeenCalledTimes(1)
  })

  it("rolls back the account payable when its financial record cannot be persisted", async () => {
    await db.collection("financial_concepts").insertOne(
      buildConcept({
        financialConceptId: "concept-payable",
        name: "Accounts to Pay",
        tag: "Accounts to Pay",
        type: ConceptType.OUTGO,
        statementCategory: StatementCategory.OPEX,
      }).toPrimitives()
    )
    await db.collection("accounts_payable").insertOne({
      accountPayableId: "payable-fail",
      churchId: CHURCH_ID,
      description: "Factura",
      amountTotal: 100,
      amountPaid: 0,
      amountPending: 100,
      status: "PENDING",
      installments: [
        {
          installmentId: "installment-fail",
          amount: 100,
          amountPaid: 0,
          amountPending: 100,
          dueDate: new Date("2026-10-31T00:00:00.000Z"),
          status: "PENDING",
        },
      ],
      supplier: {
        supplierId: "supplier-1",
        supplierType: "SUPPLIER",
        supplierDNI: "123",
        name: "Supplier",
        phone: "555",
      },
      taxes: [],
      taxAmountTotal: 0,
      taxMetadata: { status: "EXEMPT", taxExempt: true },
      taxDocument: {
        type: "INVOICE",
        date: new Date("2026-10-01T00:00:00.000Z"),
      },
      createdBy: "user-1",
      symbol: "R$",
      createdAt: new Date("2026-10-01T00:00:00.000Z"),
      updatedAt: new Date("2026-10-01T00:00:00.000Z"),
    })

    await expect(
      new PayAccountPayable(
        AvailabilityAccountMongoRepository.getInstance(),
        AccountsPayableMongoRepository.getInstance(),
        { dispatch: jest.fn() } as unknown as IQueueService,
        FinancialConceptMongoRepository.getInstance(),
        FinancialConfigurationMongoRepository.getInstance(),
        {
          execute: async () => {
            throw new Error("record failure")
          },
        } as never
      ).execute({
        accountPayableId: "payable-fail",
        costCenterId: COST_CENTER_ID,
        installmentId: "installment-fail",
        installmentIds: ["installment-fail"],
        availabilityAccountId: ACCOUNT_BANK_ID,
        amount: AmountValue.create(100),
        createdBy: "user-1",
      })
    ).rejects.toThrow("record failure")

    const payable = await db.collection("accounts_payable").findOne({
      accountPayableId: "payable-fail",
    })
    expect(payable?.status).toBe("PENDING")
    expect(payable?.amountPending).toBe(100)
    expect(await getAccount(ACCOUNT_BANK_ID)).toMatchObject({ balance: 1000 })
    expect(await db.collection("financial_records").countDocuments()).toBe(0)
  })

  it("settles an account receivable and its financial record atomically", async () => {
    const receivableConcept = buildConcept({
      financialConceptId: "concept-receivable",
      type: ConceptType.INCOME,
    })
    await db.collection("accounts_receivable").insertOne({
      accountReceivableId: "receivable-1",
      churchId: CHURCH_ID,
      description: "Receivable",
      amountTotal: 100,
      amountPaid: 0,
      amountPending: 100,
      status: "PENDING",
      installments: [
        {
          installmentId: "installment-r-1",
          amount: 100,
          amountPaid: 0,
          amountPending: 100,
          dueDate: new Date("2026-10-31T00:00:00.000Z"),
          status: "PENDING",
        },
      ],
      debtor: {
        debtorType: "MEMBER",
        debtorDNI: "123",
        name: "Debtor",
        phone: "555",
        email: "d@example.com",
        address: "Street",
      },
      token: "token",
      type: "CONTRIBUTION",
      financialConcept: receivableConcept.toPrimitives(),
      createdBy: "user-1",
      symbol: "R$",
      createdAt: new Date("2026-10-01T00:00:00.000Z"),
      updatedAt: new Date("2026-10-01T00:00:00.000Z"),
    })

    const payReceivable = new PayAccountReceivable(
      FinancialConceptMongoRepository.getInstance(),
      AvailabilityAccountMongoRepository.getInstance(),
      AccountsReceivableMongoRepository.getInstance(),
      FinanceRecordMongoRepository.getInstance(),
      createStandardUseCase()
    )
    const receivableRequest = {
      accountReceivableId: "receivable-1",
      installmentId: "installment-r-1",
      installmentIds: ["installment-r-1"],
      financialTransactionId: "urn:financialRecord:receivable-payment",
      availabilityAccountId: ACCOUNT_BANK_ID,
      churchId: CHURCH_ID,
      amount: AmountValue.create(100),
      date: new Date("2026-10-15T00:00:00.000Z"),
      voucher: "voucher-key",
      concept: "Receivable concept",
      createdBy: "user-1",
      symbol: "R$",
    }

    await payReceivable.execute(receivableRequest)
    await payReceivable.execute(receivableRequest)

    const receivable = await db.collection("accounts_receivable").findOne({
      accountReceivableId: "receivable-1",
    })
    expect(receivable?.status).toBe("PAID")
    expect(receivable?.amountPaid).toBe(100)
    expect(receivable?.amountPending).toBe(0)
    expect(
      await db.collection("financial_records").countDocuments({
        financialRecordId: "urn:financialRecord:receivable-payment",
      })
    ).toBe(1)
    expect(await getAccount(ACCOUNT_BANK_ID)).toMatchObject({ balance: 1100 })
  })

  it("updates only administrative availability account fields without overwriting the balance", async () => {
    await db
      .collection("availability_accounts")
      .updateOne(
        { availabilityAccountId: ACCOUNT_BANK_ID },
        { $set: { balance: 1234.56 } }
      )

    await new UpdateAvailabilityAccount(
      AvailabilityAccountMongoRepository.getInstance()
    ).execute({
      availabilityAccountId: ACCOUNT_BANK_ID,
      churchId: CHURCH_ID,
      accountName: "Renamed account",
      active: false,
    })

    expect(await getAccount(ACCOUNT_BANK_ID)).toMatchObject({
      accountName: "Renamed account",
      active: false,
      balance: 1234.56,
    })
  })

  it("rebuilds cost center masters grouped and identified by currency", async () => {
    await createFinancialRecord({
      financialRecordId: "urn:financialRecord:rebuild-brl",
      amount: 100,
      date: new Date("2026-10-15T00:00:00.000Z"),
      availabilityAccount: accountFrom(ACCOUNT_BANK_ID, {
        type: AccountType.BANK,
        symbol: "R$",
        bankId: BANK_ID,
      }),
      financialConcept: buildConcept({ type: ConceptType.OUTGO }),
      financialRecordType: FinancialRecordType.OUTGO,
      costCenter: {
        costCenterId: COST_CENTER_ID,
        churchId: CHURCH_ID,
        name: "Cost Center",
      } as never,
    })
    await createFinancialRecord({
      financialRecordId: "urn:financialRecord:rebuild-usd",
      amount: 40,
      date: new Date("2026-10-15T00:00:00.000Z"),
      availabilityAccount: accountFrom(ACCOUNT_USD_ID, {
        type: AccountType.BANK,
        symbol: "US$",
        bankId: BANK_ID,
      }),
      financialConcept: buildConcept({ type: ConceptType.OUTGO }),
      financialRecordType: FinancialRecordType.OUTGO,
      costCenter: {
        costCenterId: COST_CENTER_ID,
        churchId: CHURCH_ID,
        name: "Cost Center",
      } as never,
    })

    await CostCenterMasterMongoRepository.getInstance().rebuildCostCentersMaster(
      {
        churchId: CHURCH_ID,
        year: 2026,
        month: 10,
      }
    )

    expect(
      await getCostCenterMaster(COST_CENTER_ID, { year: 2026, month: 10 }, "R$")
    ).toMatchObject({
      total: 100,
      symbol: "R$",
    })
    expect(
      await getCostCenterMaster(
        COST_CENTER_ID,
        { year: 2026, month: 10 },
        "US$"
      )
    ).toMatchObject({
      total: 40,
      symbol: "US$",
    })
    expect(
      await db.collection("cost_centers_master").countDocuments({
        churchId: CHURCH_ID,
        month: 10,
        year: 2026,
      })
    ).toBe(2)
  })

  it("does not assign R$ when rebuilding cost centers from records without currency", async () => {
    await db.collection("financial_records").insertOne({
      financialRecordId: "urn:financialRecord:rebuild-without-currency",
      churchId: CHURCH_ID,
      amount: 100,
      date: new Date("2026-10-15T00:00:00.000Z"),
      status: FinancialRecordStatus.CLEARED,
      type: FinancialRecordType.OUTGO,
      costCenter: { costCenterId: COST_CENTER_ID, name: "Cost Center" },
      availabilityAccount: {
        availabilityAccountId: "account-legacy",
        accountName: "Legacy",
        accountType: "BANK",
      },
      financialConcept: {
        affectsResult: true,
        affectsBalance: false,
      },
    })

    await expect(
      CostCenterMasterMongoRepository.getInstance().rebuildCostCentersMaster({
        churchId: CHURCH_ID,
        year: 2026,
        month: 10,
      })
    ).rejects.toThrow("without currency")

    expect(
      await db.collection("cost_centers_master").countDocuments({
        churchId: CHURCH_ID,
        month: 10,
        year: 2026,
      })
    ).toBe(0)
  })

  it("books a recurring payment in its accounting competence period and closes the payment in the same transaction", async () => {
    await db.collection("recurringPayments").insertOne({
      recurringPaymentId: "recurring-1",
      churchId: CHURCH_ID,
      financialConceptId: "concept-outgo",
      costCenterId: COST_CENTER_ID,
      name: "Energy",
      type: "FIXED",
      amount: 100,
      dayOfMonth: 10,
      status: "ACTIVE",
      currentPayment: {
        competence: "2026-11",
        externalReference: "urn:recurringPayment:recurring-1:2026-11",
        amount: 100,
        paymentMethod: "PIX",
        bankId: BANK_ID,
        availabilityAccountId: ACCOUNT_BANK_ID,
        status: "PAID",
        updatedAt: new Date("2026-11-04T12:00:00.000Z"),
      },
    })

    await createFinancialRecord({
      financialRecordId: "urn:financialRecord:recurring-1",
      amount: 100,
      date: new Date("2026-12-02T00:00:00.000Z"),
      financialRecordType: FinancialRecordType.OUTGO,
      status: FinancialRecordStatus.RECONCILED,
      financialConcept: buildConcept({
        financialConceptId: "concept-outgo",
        type: ConceptType.OUTGO,
      }),
      costCenter: {
        costCenterId: COST_CENTER_ID,
        churchId: CHURCH_ID,
        name: "Cost Center",
      } as never,
      recurringPaymentId: "recurring-1",
      reference: { type: "RECURRING_PAYMENT", entityId: "recurring-1" },
      recurringCompetence: "2026-11",
      bankingExternalReference: "urn:recurringPayment:recurring-1:2026-11",
    })

    expect(
      await getMaster(ACCOUNT_BANK_ID, { year: 2026, month: 12 })
    ).toBeNull()

    await createFinancialRecord({
      financialRecordId: "urn:financialRecord:december-regular-1",
      amount: 50,
      date: new Date("2026-12-10T00:00:00.000Z"),
      financialRecordType: FinancialRecordType.OUTGO,
      financialConcept: buildConcept({ type: ConceptType.OUTGO }),
      costCenter: {
        costCenterId: COST_CENTER_ID,
        churchId: CHURCH_ID,
        name: "Cost Center",
      } as never,
    })

    expect(
      await getMaster(ACCOUNT_BANK_ID, { year: 2026, month: 11 })
    ).toMatchObject({
      totalOutput: 100,
      totalInput: 0,
    })
    expect(
      await getCostCenterMaster(COST_CENTER_ID, { year: 2026, month: 11 })
    ).toMatchObject({
      total: 100,
    })

    await AvailabilityAccountMasterMongoRepository.getInstance().rebuildAvailabilityAccountsMaster(
      { churchId: CHURCH_ID, year: 2026, month: 11 }
    )
    await AvailabilityAccountMasterMongoRepository.getInstance().rebuildAvailabilityAccountsMaster(
      { churchId: CHURCH_ID, year: 2026, month: 12 }
    )
    await CostCenterMasterMongoRepository.getInstance().rebuildCostCentersMaster(
      { churchId: CHURCH_ID, year: 2026, month: 11 }
    )
    await CostCenterMasterMongoRepository.getInstance().rebuildCostCentersMaster(
      { churchId: CHURCH_ID, year: 2026, month: 12 }
    )

    expect(
      await getMaster(ACCOUNT_BANK_ID, { year: 2026, month: 11 })
    ).toMatchObject({
      totalOutput: 100,
      totalInput: 0,
    })
    expect(
      await getMaster(ACCOUNT_BANK_ID, { year: 2026, month: 12 })
    ).toMatchObject({
      totalOutput: 50,
      totalInput: 0,
    })
    expect(
      await getCostCenterMaster(COST_CENTER_ID, { year: 2026, month: 11 })
    ).toMatchObject({
      total: 100,
    })
    expect(
      await getCostCenterMaster(COST_CENTER_ID, { year: 2026, month: 12 })
    ).toMatchObject({
      total: 50,
    })
    const recurring = await db.collection("recurringPayments").findOne({
      recurringPaymentId: "recurring-1",
    })
    expect(recurring?.currentPayment).toBeUndefined()
  })

  it("keeps availability and cost center accumulators separated by currency", async () => {
    await createFinancialRecord({
      financialRecordId: "urn:financialRecord:brl",
      amount: 100,
      date: new Date("2026-10-15T00:00:00.000Z"),
      availabilityAccount: accountFrom(ACCOUNT_BANK_ID, {
        type: AccountType.BANK,
        symbol: "R$",
        bankId: BANK_ID,
      }),
      financialConcept: buildConcept({ type: ConceptType.OUTGO }),
      financialRecordType: FinancialRecordType.OUTGO,
      costCenter: {
        costCenterId: COST_CENTER_ID,
        churchId: CHURCH_ID,
        name: "Cost Center",
      } as never,
    })
    await createFinancialRecord({
      financialRecordId: "urn:financialRecord:usd",
      amount: 40,
      date: new Date("2026-10-15T00:00:00.000Z"),
      availabilityAccount: accountFrom(ACCOUNT_USD_ID, {
        type: AccountType.BANK,
        symbol: "US$",
        bankId: BANK_ID,
      }),
      financialConcept: buildConcept({ type: ConceptType.OUTGO }),
      financialRecordType: FinancialRecordType.OUTGO,
      costCenter: {
        costCenterId: COST_CENTER_ID,
        churchId: CHURCH_ID,
        name: "Cost Center",
      } as never,
    })

    expect(
      await getMaster(ACCOUNT_BANK_ID, { year: 2026, month: 10 })
    ).toMatchObject({
      totalOutput: 100,
      availabilityAccount: { symbol: "R$" },
    })
    expect(
      await getMaster(ACCOUNT_USD_ID, { year: 2026, month: 10 })
    ).toMatchObject({
      totalOutput: 40,
      availabilityAccount: { symbol: "US$" },
    })
    expect(
      await getCostCenterMaster(COST_CENTER_ID, { year: 2026, month: 10 }, "R$")
    ).toMatchObject({ total: 100, symbol: "R$" })
    expect(
      await getCostCenterMaster(
        COST_CENTER_ID,
        { year: 2026, month: 10 },
        "US$"
      )
    ).toMatchObject({ total: 40, symbol: "US$" })
  })

  it("does not lose amounts under concurrent operations on the same availability account", async () => {
    const amount = 10
    const operations = 8
    const useCase = createStandardUseCase()

    await Promise.all(
      Array.from({ length: operations }, (_, index) =>
        useCase.execute(
          recordArgs({
            financialRecordId: `urn:financialRecord:concurrent-account-${index}`,
            amount,
          })
        )
      )
    )

    expect(await getAccount(ACCOUNT_BANK_ID)).toMatchObject({
      balance: 1000 + amount * operations,
    })
    expect(
      await getMaster(ACCOUNT_BANK_ID, { year: 2026, month: 10 })
    ).toMatchObject({
      totalInput: amount * operations,
    })
    expect(await db.collection("financial_records").countDocuments()).toBe(
      operations
    )
  })

  it("does not lose amounts under concurrent operations on the same cost center", async () => {
    const amount = 10
    const operations = 6
    const accounts = Array.from({ length: operations }, (_, index) => {
      const accountId = `account-concurrent-${index}`
      return seedAccount(accountId, {
        accountType: AccountType.BANK,
        balance: 1000,
        symbol: "R$",
        bankId: BANK_ID,
      }).then(() => accountId)
    })
    const accountIds = await Promise.all(accounts)
    const useCase = createStandardUseCase()

    await Promise.all(
      accountIds.map((accountId, index) =>
        useCase.execute(
          recordArgs({
            financialRecordId: `urn:financialRecord:concurrent-cc-${index}`,
            amount,
            financialRecordType: FinancialRecordType.OUTGO,
            financialConcept: buildConcept({ type: ConceptType.OUTGO }),
            availabilityAccount: accountFrom(accountId, {
              type: AccountType.BANK,
              symbol: "R$",
              bankId: BANK_ID,
            }),
            costCenter: {
              costCenterId: COST_CENTER_ID,
              churchId: CHURCH_ID,
              name: "Cost Center",
            } as never,
          })
        )
      )
    )

    expect(
      await getCostCenterMaster(COST_CENTER_ID, { year: 2026, month: 10 })
    ).toMatchObject({
      total: amount * operations,
    })
  })

  it("isolates concurrent cost center masters by church and rejects same-church duplicates", async () => {
    const repository = CostCenterMasterMongoRepository.getInstance()
    const period = { year: 2026, month: 10 }
    const operations = 8
    const lastMove = new Date("2026-10-15T00:00:00.000Z")

    await Promise.all(
      ["church-a", "church-b"].flatMap((churchId) =>
        Array.from({ length: operations }, () =>
          repository.incrementTotal({
            churchId,
            costCenterId: "shared-cost-center",
            costCenterName: "Shared cost center",
            symbol: "R$",
            amount: 10,
            period,
            lastMove,
          })
        )
      )
    )

    const masters = await db
      .collection("cost_centers_master")
      .find({ costCenterMasterId: "10-2026-shared-cost-center-R$" })
      .sort({ churchId: 1 })
      .toArray()

    expect(masters).toHaveLength(2)
    expect(masters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ churchId: "church-a", total: 80 }),
        expect.objectContaining({ churchId: "church-b", total: 80 }),
      ])
    )

    await expect(
      db.collection("cost_centers_master").insertOne({
        churchId: "church-a",
        costCenterMasterId: "10-2026-shared-cost-center-R$",
        costCenter: {
          costCenterId: "shared-cost-center",
          costCenterName: "Shared cost center",
        },
        month: 10,
        year: 2026,
        total: 80,
        lastMove,
        symbol: "R$",
      })
    ).rejects.toThrow()
  })

  it("rolls back every persistence stage completely", async () => {
    const stages = [
      {
        name: "financial record",
        repositories: () => ({
          financialRecordRepository: Object.assign(
            Object.create(FinanceRecordMongoRepository.getInstance()),
            {
              upsert: async () => {
                throw new Error("stage:financialRecord")
              },
            }
          ),
        }),
      },
      {
        name: "availability account balance",
        repositories: () => ({
          availabilityAccountRepository: Object.assign(
            Object.create(AvailabilityAccountMongoRepository.getInstance()),
            {
              adjustBalance: async () => {
                throw new Error("stage:balance")
              },
            }
          ),
        }),
      },
      {
        name: "availability account master",
        repositories: () => ({
          availabilityAccountMasterRepository: Object.assign(
            Object.create(
              AvailabilityAccountMasterMongoRepository.getInstance()
            ),
            {
              incrementMovement: async () => {
                throw new Error("stage:availabilityMaster")
              },
            }
          ),
        }),
      },
      {
        name: "cost center master",
        repositories: () => ({
          costCenterMasterRepository: Object.assign(
            Object.create(CostCenterMasterMongoRepository.getInstance()),
            {
              incrementTotal: async () => {
                throw new Error("stage:costCenterMaster")
              },
            }
          ),
        }),
      },
      {
        name: "bank movement",
        repositories: () => ({
          movementBankRepository: Object.assign(
            Object.create(MovementBankMongoRepository.getInstance()),
            {
              upsert: async () => {
                throw new Error("stage:bankMovement")
              },
            }
          ),
        }),
      },
    ]

    for (const stage of stages) {
      await db.collection("financial_records").deleteMany({})
      await db.collection("availability_accounts_master").deleteMany({})
      await db.collection("cost_centers_master").deleteMany({})
      await db.collection("movement_bank").deleteMany({})
      await db
        .collection("availability_accounts")
        .updateOne(
          { availabilityAccountId: ACCOUNT_BANK_ID },
          { $set: { balance: 1000 } }
        )

      const useCase = createUseCaseWithOverrides(stage.repositories())

      await expect(
        useCase.execute(
          recordArgs({
            financialRecordId: `urn:financialRecord:stage-${stage.name}`,
            amount: 100,
            financialRecordType: FinancialRecordType.OUTGO,
            financialConcept: buildConcept({ type: ConceptType.OUTGO }),
            costCenter: {
              costCenterId: COST_CENTER_ID,
              churchId: CHURCH_ID,
              name: "Cost Center",
            } as never,
          })
        )
      ).rejects.toThrow(`stage:`)

      expect(await db.collection("financial_records").countDocuments()).toBe(0)
      expect(
        await db.collection("availability_accounts_master").countDocuments()
      ).toBe(0)
      expect(await db.collection("cost_centers_master").countDocuments()).toBe(
        0
      )
      expect(await db.collection("movement_bank").countDocuments()).toBe(0)
      expect(await getAccount(ACCOUNT_BANK_ID)).toMatchObject({ balance: 1000 })
    }
  })

  it("applies realization effects exactly once when a pending record is cleared and the update is retried", async () => {
    await createFinancialRecord({
      financialRecordId: "urn:financialRecord:pending-1",
      amount: 100,
      status: FinancialRecordStatus.PENDING,
      financialRecordType: FinancialRecordType.OUTGO,
      financialConcept: buildConcept({ type: ConceptType.OUTGO }),
      costCenter: {
        costCenterId: COST_CENTER_ID,
        churchId: CHURCH_ID,
        name: "Cost Center",
      } as never,
    })

    expect(await getAccount(ACCOUNT_BANK_ID)).toMatchObject({ balance: 1000 })
    expect(await db.collection("movement_bank").countDocuments()).toBe(0)

    const updateUseCase = new UpdateFinancialRecord(
      FinancialYearMongoRepository.getInstance(),
      FinanceRecordMongoRepository.getInstance(),
      AvailabilityAccountMongoRepository.getInstance(),
      new ApplyFinancialRecordEffects(
        AvailabilityAccountMongoRepository.getInstance(),
        AvailabilityAccountMasterMongoRepository.getInstance(),
        FinancialConfigurationMongoRepository.getInstance(),
        CostCenterMasterMongoRepository.getInstance(),
        MovementBankMongoRepository.getInstance(),
        BankMongoRepository.getInstance()
      )
    )
    const stored = await db.collection("financial_records").findOne({
      financialRecordId: "urn:financialRecord:pending-1",
    })
    const updateArgs = {
      financialRecord: { ...stored, id: stored?._id.toString() },
      status: FinancialRecordStatus.CLEARED,
    }

    await updateUseCase.execute(updateArgs)
    await updateUseCase.execute(updateArgs)

    expect(await getAccount(ACCOUNT_BANK_ID)).toMatchObject({ balance: 900 })
    expect(
      await getMaster(ACCOUNT_BANK_ID, { year: 2026, month: 10 })
    ).toMatchObject({
      totalOutput: 100,
      totalInput: 0,
    })
    expect(
      await getCostCenterMaster(COST_CENTER_ID, { year: 2026, month: 10 })
    ).toMatchObject({ total: 100 })
    expect(await db.collection("movement_bank").countDocuments()).toBe(1)
  })

  it("does not reapply financial effects when the same operation is re-executed after commit", async () => {
    const useCase = createStandardUseCase()
    const args = recordArgs({
      financialRecordId: "urn:financialRecord:idempotent-1",
      amount: 75,
      costCenter: {
        costCenterId: COST_CENTER_ID,
        churchId: CHURCH_ID,
        name: "Cost Center",
      } as never,
    })

    await useCase.execute(args)
    await useCase.execute(args)

    expect(
      await db.collection("financial_records").countDocuments({
        financialRecordId: "urn:financialRecord:idempotent-1",
      })
    ).toBe(1)
    expect(await getAccount(ACCOUNT_BANK_ID)).toMatchObject({ balance: 1075 })
    expect(
      await getMaster(ACCOUNT_BANK_ID, { year: 2026, month: 10 })
    ).toMatchObject({
      totalInput: 75,
    })
    expect(
      await getCostCenterMaster(COST_CENTER_ID, { year: 2026, month: 10 })
    ).toMatchObject({
      total: 75,
    })
    expect(await db.collection("movement_bank").countDocuments()).toBe(1)

    const updateUseCase = new UpdateFinancialRecord(
      FinancialYearMongoRepository.getInstance(),
      FinanceRecordMongoRepository.getInstance(),
      AvailabilityAccountMongoRepository.getInstance(),
      new ApplyFinancialRecordEffects(
        AvailabilityAccountMongoRepository.getInstance(),
        AvailabilityAccountMasterMongoRepository.getInstance(),
        FinancialConfigurationMongoRepository.getInstance(),
        CostCenterMasterMongoRepository.getInstance(),
        MovementBankMongoRepository.getInstance(),
        BankMongoRepository.getInstance()
      )
    )
    const stored = await db.collection("financial_records").findOne({
      financialRecordId: "urn:financialRecord:idempotent-1",
    })
    const updateArgs = {
      financialRecord: { ...stored },
      status: FinancialRecordStatus.CLEARED,
    }
    await updateUseCase.execute(updateArgs)
    await updateUseCase.execute(updateArgs)
    expect(await getAccount(ACCOUNT_BANK_ID)).toMatchObject({ balance: 1075 })
  })

  it("recovers one committed winner for ten concurrent financial record retries", async () => {
    const useCase = createStandardUseCase()
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        useCase.execute(
          recordArgs({
            financialRecordId: "urn:financialRecord:concurrent-idempotent-1",
            amount: 75,
            description: `Retry ${index}`,
            voucher: `voucher-${index}`,
            createdBy: `user-${index}`,
            costCenter: {
              costCenterId: COST_CENTER_ID,
              churchId: CHURCH_ID,
              name: "Cost Center",
            } as never,
          })
        )
      )
    )

    expect(
      new Set(results.map((record) => record.getFinancialRecordId())).size
    ).toBe(1)
    expect(
      await db.collection("financial_records").countDocuments({
        financialRecordId: "urn:financialRecord:concurrent-idempotent-1",
      })
    ).toBe(1)
    expect(await getAccount(ACCOUNT_BANK_ID)).toMatchObject({ balance: 1075 })
    expect(
      await getMaster(ACCOUNT_BANK_ID, { year: 2026, month: 10 })
    ).toMatchObject({ totalInput: 75 })
    expect(
      await getCostCenterMaster(COST_CENTER_ID, { year: 2026, month: 10 })
    ).toMatchObject({ total: 75 })
    expect(await db.collection("movement_bank").countDocuments()).toBe(1)
  })

  function incomeRegistration(create = createStandardUseCase()) {
    const { dependencies, receiptStorage, storage, uploadedVouchers } =
      createTelegramExpenseRegistration(create)
    const { configuration, ...deps } = dependencies
    return {
      service: new TelegramIncomeRegistration({
        ...deps,
        banks: BankMongoRepository.getInstance(),
      }),
      receiptStorage,
      storage,
      uploadedVouchers,
    }
  }
  function incomeInput(
    account: string,
    sessionId = "income"
  ): TelegramIncomeRegistrationInput {
    const cash = account === ACCOUNT_CASH_ID
    const { costCenterId, ...base } = telegramExpenseInput(sessionId)
    const values = { date: "2026-10-15", amount: "200.00" }
    return {
      ...base,
      action: "INCOME",
      timezone: "America/Sao_Paulo",
      description: "Oferta",
      availabilityAccountId: account,
      attachments: cash ? [] : base.attachments,
      ...(cash
        ? {
            incomeMode: "CASH",
            receivedAmount: values.amount,
            receivedDate: values.date,
          }
        : { incomeMode: "BANK" }),
      response: {
        operationType: "INCOME",
        requestId: "income-1",
        status: "VALID",
        issues: [],
        financialConcept: {
          status: "MATCHED",
          financialConceptId: "concept-1",
        },
        ...(cash ? {} : { income: values }),
      },
      requestedFinancialConcepts: [
        { financialConceptId: "concept-1", name: "Concept" },
      ],
    }
  }
  async function seedIncome() {
    await db
      .collection("financial_concepts")
      .insertOne(buildConcept().toPrimitives())
  }
  async function assertIncome(account: string, count: number) {
    expect(await db.collection("financial_records").countDocuments()).toBe(
      count
    )
    expect(await getAccount(account)).toMatchObject({
      balance: 1000 + 200 * count,
    })
    expect(await getMaster(account, { month: 10, year: 2026 })).toMatchObject({
      totalInput: 200 * count,
      totalOutput: 0,
    })
    expect(await db.collection("cost_centers_master").countDocuments()).toBe(0)
    const moves = await db.collection("movement_bank").find().toArray()
    expect(moves).toHaveLength(account === ACCOUNT_BANK_ID ? count : 0)
    for (const move of moves)
      expect(move).toMatchObject({ operationType: "DEPOSIT", amount: 200 })
  }
  it.each([ACCOUNT_CASH_ID, ACCOUNT_BANK_ID, "wallet"])(
    "Telegram INCOME %s commits once under ten concurrent retries",
    async (account) => {
      await seedIncome()
      if (account === "wallet")
        await seedAccount(account, {
          accountType: AccountType.WALLET,
          balance: 1000,
          symbol: "R$",
        })
      const f = incomeRegistration()
      const input = incomeInput(account)
      const results = await Promise.all(
        Array.from({ length: 10 }, () => f.service.execute(input))
      )
      const id = deterministicTelegramIncomeFinancialRecordId(
        CHURCH_ID,
        input.sessionId
      )
      expect(
        new Set(results.map((r) => r.financialRecord.getFinancialRecordId()))
      ).toEqual(new Set([id]))
      expect(id).not.toBe(
        deterministicTelegramIncomeFinancialRecordId("other", input.sessionId)
      )
      expect(id).not.toBe(
        deterministicTelegramExpenseFinancialRecordId(
          CHURCH_ID,
          input.sessionId
        )
      )
      await assertIncome(account, 1)
      const stored = await db
        .collection("financial_records")
        .findOne({ financialRecordId: id })
      expect(stored?.status).toBe(
        account === ACCOUNT_CASH_ID ? "RECONCILED" : "CLEARED"
      )
      if (account === ACCOUNT_CASH_ID) {
        expect(f.receiptStorage.store).not.toHaveBeenCalled()
        expect(stored?.voucher).toBeFalsy()
      } else expect(f.uploadedVouchers).toContain(stored?.voucher)
      expect(
        f.storage.deleteFile.mock.calls.map(([path]) => path).sort()
      ).toEqual(
        f.uploadedVouchers.filter((path) => path !== stored?.voucher).sort()
      )
      if (account === ACCOUNT_BANK_ID) {
        const updateUseCase = new UpdateFinancialRecord(
          FinancialYearMongoRepository.getInstance(),
          FinanceRecordMongoRepository.getInstance(),
          AvailabilityAccountMongoRepository.getInstance(),
          new ApplyFinancialRecordEffects(
            AvailabilityAccountMongoRepository.getInstance(),
            AvailabilityAccountMasterMongoRepository.getInstance(),
            FinancialConfigurationMongoRepository.getInstance(),
            CostCenterMasterMongoRepository.getInstance(),
            MovementBankMongoRepository.getInstance(),
            BankMongoRepository.getInstance()
          )
        )

        await updateUseCase.execute({
          financialRecord: { ...stored, id: stored!._id.toString() },
          status: FinancialRecordStatus.RECONCILED,
        })
        expect(
          (
            await db
              .collection("financial_records")
              .findOne({ financialRecordId: id })
          )?.status
        ).toBe("RECONCILED")
      }
      await db
        .collection("financial_months")
        .updateOne(
          { churchId: CHURCH_ID, month: 10, year: 2026 },
          { $set: { closed: true } }
        )
      await db
        .collection("financial_concepts")
        .updateMany({}, { $set: { active: false } })
      const retry = incomeRegistration()
      await retry.service.execute(input)
      expect(retry.receiptStorage.store).not.toHaveBeenCalled()
      await assertIncome(account, 1)
    }
  )
  it("Telegram INCOME sums two concurrent sessions", async () => {
    await seedIncome()
    const f = incomeRegistration()
    await Promise.all(
      ["one", "two"].map((id) =>
        f.service.execute(incomeInput(ACCOUNT_BANK_ID, id))
      )
    )
    await assertIncome(ACCOUNT_BANK_ID, 2)
  })
  it("separates Telegram INCOME across churches and EXPENSE in the same session", async () => {
    await seedIncome()
    await seedExpenseConcept()
    const session = "shared"
    const other = "church-2"
    await seedStandardMonths(other)
    await seedAccount("cash-2", {
      accountType: AccountType.CASH,
      balance: 1000,
      symbol: "R$",
    })
    await db
      .collection("availability_accounts")
      .updateOne(
        { availabilityAccountId: "cash-2" },
        { $set: { churchId: other } }
      )
    await db.collection("financial_concepts").insertOne(
      buildConcept({
        churchId: other,
        financialConceptId: "concept-2",
      }).toPrimitives()
    )
    const { configuration, ...dependencies } =
      createTelegramExpenseRegistration().dependencies
    const user = await dependencies.users.findByUserId("user-1")
    dependencies.users = {
      findByUserId: async () =>
        ({ ...user, getChurchId: () => other }) as never,
    }
    const second = incomeInput(ACCOUNT_CASH_ID, session)
    second.churchId = other
    second.availabilityAccountId = "cash-2"
    second.requestedFinancialConcepts = [
      { financialConceptId: "concept-2", name: "Concept" },
    ]
    second.response.financialConcept.financialConceptId = "concept-2"
    await incomeRegistration().service.execute(
      incomeInput(ACCOUNT_CASH_ID, session)
    )
    await new TelegramIncomeRegistration({
      ...dependencies,
      banks: BankMongoRepository.getInstance(),
    }).execute(second)
    await createTelegramExpenseRegistration().service.execute(
      telegramExpenseInput(session)
    )
    const records = await db.collection("financial_records").find().toArray()
    expect(new Set(records.map((r) => r.financialRecordId))).toEqual(
      new Set([
        deterministicTelegramIncomeFinancialRecordId(CHURCH_ID, session),
        deterministicTelegramIncomeFinancialRecordId(other, session),
        deterministicTelegramExpenseFinancialRecordId(CHURCH_ID, session),
      ])
    )
    expect(await getAccount(ACCOUNT_CASH_ID)).toMatchObject({ balance: 1200 })
    expect(
      await db.collection("availability_accounts").findOne({ churchId: other })
    ).toMatchObject({ balance: 1200 })
  })
  it("Telegram INCOME rolls back failed effects and recovers", async () => {
    await seedIncome()
    const failed = incomeRegistration(
      createUseCaseWithOverrides({
        movementBankRepository: Object.assign(
          Object.create(MovementBankMongoRepository.getInstance()),
          {
            upsert: async () => {
              throw new Error("induced")
            },
          }
        ),
      })
    )
    const input = incomeInput(ACCOUNT_BANK_ID)
    await expect(failed.service.execute(input)).rejects.toThrow(
      "Income registration failed"
    )
    for (const collection of [
      "financial_records",
      "movement_bank",
      "availability_accounts_master",
      "cost_centers_master",
    ])
      expect(await db.collection(collection).countDocuments()).toBe(0)
    expect(await getAccount(ACCOUNT_BANK_ID)).toMatchObject({ balance: 1000 })
    expect(failed.storage.deleteFile).not.toHaveBeenCalled()
    await incomeRegistration().service.execute(input)
    await assertIncome(ACCOUNT_BANK_ID, 1)
  })
  it("registers one EXPENSE and one set of effects for ten concurrent Telegram retries", async () => {
    await seedExpenseConcept()
    const registration = createTelegramExpenseRegistration()
    const input = telegramExpenseInput("telegram-expense-concurrent")

    const results = await Promise.all(
      Array.from({ length: 10 }, () => registration.service.execute(input))
    )

    expect(
      new Set(
        results.map((result) => result.financialRecord.getFinancialRecordId())
      ).size
    ).toBe(1)
    expect(await db.collection("financial_records").countDocuments()).toBe(1)
    expect(await db.collection("movement_bank").countDocuments()).toBe(1)
    expect(await getAccount(ACCOUNT_BANK_ID)).toMatchObject({ balance: 914.08 })
    expect(
      await getMaster(ACCOUNT_BANK_ID, { year: 2026, month: 10 })
    ).toMatchObject({ totalOutput: 85.92 })
    expect(
      await getCostCenterMaster(COST_CENTER_ID, { year: 2026, month: 10 })
    ).toMatchObject({ total: 85.92 })
    const stored = await db.collection("financial_records").findOne({})
    expect(stored?.voucher).toBeDefined()
    expect(registration.uploadedVouchers).toContain(stored?.voucher)
    expect(
      new Set(
        registration.storage.deleteFile.mock.calls.map(
          ([voucher]: [string]) => voucher
        )
      )
    ).toEqual(
      new Set(
        registration.uploadedVouchers.filter(
          (voucher) => voucher !== stored?.voucher
        )
      )
    )
  })

  it("recovers an EXPENSE after the month closes without generating another voucher", async () => {
    await seedExpenseConcept()
    const first = createTelegramExpenseRegistration()
    const input = telegramExpenseInput("telegram-expense-period")
    const registered = await first.service.execute(input)

    await db
      .collection("financial_months")
      .updateOne(
        { churchId: CHURCH_ID, month: 10, year: 2026 },
        { $set: { closed: true } }
      )

    const retry = createTelegramExpenseRegistration()
    const recovered = await retry.service.execute(input)

    expect(recovered.financialRecord.getFinancialRecordId()).toBe(
      registered.financialRecord.getFinancialRecordId()
    )
    expect(retry.receiptStorage.store).not.toHaveBeenCalled()
    expect(await db.collection("financial_records").countDocuments()).toBe(1)
  })

  it("rolls back an EXPENSE effect failure and allows a subsequent retry", async () => {
    await seedExpenseConcept()
    const failingCreateFinancialRecord = createUseCaseWithOverrides({
      availabilityAccountRepository: Object.assign(
        Object.create(AvailabilityAccountMongoRepository.getInstance()),
        {
          adjustBalance: async () => {
            throw new Error("stage:expense-balance")
          },
        }
      ),
    })
    const failed = createTelegramExpenseRegistration(
      failingCreateFinancialRecord
    )
    const input = telegramExpenseInput("telegram-expense-rollback")

    await expect(failed.service.execute(input)).rejects.toThrow(
      "Expense registration failed"
    )
    expect(await db.collection("financial_records").countDocuments()).toBe(0)
    expect(await db.collection("movement_bank").countDocuments()).toBe(0)
    expect(await getAccount(ACCOUNT_BANK_ID)).toMatchObject({ balance: 1000 })
    expect(failed.storage.deleteFile).not.toHaveBeenCalled()

    const retry = createTelegramExpenseRegistration()
    await retry.service.execute(input)

    expect(await db.collection("financial_records").countDocuments()).toBe(1)
    expect(await db.collection("movement_bank").countDocuments()).toBe(1)
    expect(await getAccount(ACCOUNT_BANK_ID)).toMatchObject({ balance: 914.08 })
  })

  it("keeps master totals consistent when rebuild runs concurrently with two financial operations", async () => {
    for (let index = 0; index < 10; index++) {
      await createFinancialRecord({
        financialRecordId: `urn:financialRecord:rebuild-initial-${index}`,
        amount: 1000,
        financialRecordType: FinancialRecordType.OUTGO,
        financialConcept: buildConcept({ type: ConceptType.OUTGO }),
        costCenter: {
          costCenterId: COST_CENTER_ID,
          churchId: CHURCH_ID,
          name: "Cost Center",
        } as never,
      })
    }

    await Promise.all([
      createFinancialRecord({
        financialRecordId: "urn:financialRecord:rebuild-operation-a",
        amount: 500,
        financialRecordType: FinancialRecordType.OUTGO,
        financialConcept: buildConcept({ type: ConceptType.OUTGO }),
        costCenter: {
          costCenterId: COST_CENTER_ID,
          churchId: CHURCH_ID,
          name: "Cost Center",
        } as never,
      }),
      createFinancialRecord({
        financialRecordId: "urn:financialRecord:rebuild-operation-b",
        amount: 500,
        financialRecordType: FinancialRecordType.OUTGO,
        financialConcept: buildConcept({ type: ConceptType.OUTGO }),
        costCenter: {
          costCenterId: COST_CENTER_ID,
          churchId: CHURCH_ID,
          name: "Cost Center",
        } as never,
      }),
      AvailabilityAccountMasterMongoRepository.getInstance().rebuildAvailabilityAccountsMaster(
        {
          churchId: CHURCH_ID,
          year: 2026,
          month: 10,
        }
      ),
      CostCenterMasterMongoRepository.getInstance().rebuildCostCentersMaster({
        churchId: CHURCH_ID,
        year: 2026,
        month: 10,
      }),
    ])

    expect(
      await getMaster(ACCOUNT_BANK_ID, { year: 2026, month: 10 })
    ).toMatchObject({
      totalInput: 0,
      totalOutput: 11000,
    })
    expect(
      await getCostCenterMaster(COST_CENTER_ID, { year: 2026, month: 10 })
    ).toMatchObject({
      total: 11000,
    })
    expect(await db.collection("financial_records").countDocuments()).toBe(12)
    expect(await db.collection("movement_bank").countDocuments()).toBe(12)
    expect(await getAccount(ACCOUNT_BANK_ID)).toMatchObject({
      balance: -10000,
    })
  })

  it("keeps existing masters consistent under concurrent financial operations", async () => {
    await createFinancialRecord({
      financialRecordId: "urn:financialRecord:existing-master-initial",
      amount: 1000,
      financialRecordType: FinancialRecordType.OUTGO,
      financialConcept: buildConcept({ type: ConceptType.OUTGO }),
      costCenter: {
        costCenterId: COST_CENTER_ID,
        churchId: CHURCH_ID,
        name: "Cost Center",
      } as never,
    })

    await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        createFinancialRecord({
          financialRecordId: `urn:financialRecord:existing-master-${index}`,
          amount: 100,
          financialRecordType: FinancialRecordType.OUTGO,
          financialConcept: buildConcept({ type: ConceptType.OUTGO }),
          costCenter: {
            costCenterId: COST_CENTER_ID,
            churchId: CHURCH_ID,
            name: "Cost Center",
          } as never,
        })
      )
    )

    expect(
      await getMaster(ACCOUNT_BANK_ID, { year: 2026, month: 10 })
    ).toMatchObject({
      totalOutput: 1600,
    })
    expect(
      await getCostCenterMaster(COST_CENTER_ID, { year: 2026, month: 10 })
    ).toMatchObject({
      total: 1600,
    })
  })

  it("handles concurrent creation of missing masters with currency grouping", async () => {
    await db.collection("financial_records").insertOne({
      financialRecordId: "urn:financialRecord:concurrent-master-seed",
      churchId: CHURCH_ID,
      amount: 100,
      date: new Date("2026-10-15T00:00:00.000Z"),
      status: FinancialRecordStatus.CLEARED,
      type: FinancialRecordType.OUTGO,
      costCenter: { costCenterId: COST_CENTER_ID, name: "Cost Center" },
      availabilityAccount: {
        availabilityAccountId: ACCOUNT_USD_ID,
        accountName: ACCOUNT_USD_ID,
        accountType: AccountType.BANK,
        symbol: "US$",
      },
      financialConcept: {
        affectsCashFlow: true,
        affectsResult: true,
        affectsBalance: false,
      },
    })

    const usdAccount = accountFrom(ACCOUNT_USD_ID, {
      type: AccountType.BANK,
      symbol: "US$",
      bankId: BANK_ID,
    })

    await Promise.all([
      AvailabilityAccountMasterMongoRepository.getInstance().rebuildAvailabilityAccountsMaster(
        {
          churchId: CHURCH_ID,
          year: 2026,
          month: 10,
        }
      ),
      CostCenterMasterMongoRepository.getInstance().rebuildCostCentersMaster({
        churchId: CHURCH_ID,
        year: 2026,
        month: 10,
      }),
      createFinancialRecord({
        financialRecordId: "urn:financialRecord:concurrent-master-a",
        amount: 500,
        financialRecordType: FinancialRecordType.OUTGO,
        financialConcept: buildConcept({ type: ConceptType.OUTGO }),
        availabilityAccount: usdAccount,
        costCenter: {
          costCenterId: COST_CENTER_ID,
          churchId: CHURCH_ID,
          name: "Cost Center",
        } as never,
      }),
      createFinancialRecord({
        financialRecordId: "urn:financialRecord:concurrent-master-b",
        amount: 500,
        financialRecordType: FinancialRecordType.OUTGO,
        financialConcept: buildConcept({ type: ConceptType.OUTGO }),
        availabilityAccount: usdAccount,
        costCenter: {
          costCenterId: COST_CENTER_ID,
          churchId: CHURCH_ID,
          name: "Cost Center",
        } as never,
      }),
    ])

    expect(
      await getMaster(ACCOUNT_USD_ID, { year: 2026, month: 10 })
    ).toMatchObject({
      totalOutput: 1100,
    })
    expect(
      await getCostCenterMaster(
        COST_CENTER_ID,
        { year: 2026, month: 10 },
        "US$"
      )
    ).toMatchObject({
      total: 1100,
      symbol: "US$",
    })
    expect(
      await db.collection("availability_accounts_master").countDocuments({
        availabilityAccountMasterId: `10-2026-${ACCOUNT_USD_ID}`,
      })
    ).toBe(1)
    expect(
      await db.collection("cost_centers_master").countDocuments({
        costCenterMasterId: `10-2026-${COST_CENTER_ID}-US$`,
      })
    ).toBe(1)
  })

  it("does not lose a master created concurrently while rebuilding an empty period", async () => {
    await Promise.all([
      AvailabilityAccountMasterMongoRepository.getInstance().rebuildAvailabilityAccountsMaster(
        {
          churchId: CHURCH_ID,
          year: 2026,
          month: 10,
        }
      ),
      CostCenterMasterMongoRepository.getInstance().rebuildCostCentersMaster({
        churchId: CHURCH_ID,
        year: 2026,
        month: 10,
      }),
      createFinancialRecord({
        financialRecordId: "urn:financialRecord:empty-rebuild-concurrent",
        amount: 500,
        financialRecordType: FinancialRecordType.OUTGO,
        financialConcept: buildConcept({ type: ConceptType.OUTGO }),
        costCenter: {
          costCenterId: COST_CENTER_ID,
          churchId: CHURCH_ID,
          name: "Cost Center",
        } as never,
      }),
    ])

    expect(
      await getMaster(ACCOUNT_BANK_ID, { year: 2026, month: 10 })
    ).toMatchObject({
      totalOutput: 500,
    })
    expect(
      await getCostCenterMaster(COST_CENTER_ID, { year: 2026, month: 10 })
    ).toMatchObject({
      total: 500,
    })
    expect(await db.collection("financial_records").countDocuments()).toBe(1)
  })

  it("supports two concurrent rebuilds of the same period", async () => {
    await db.collection("financial_records").insertMany([
      {
        financialRecordId: "urn:financialRecord:double-rebuild-1",
        churchId: CHURCH_ID,
        amount: 300,
        date: new Date("2026-10-15T00:00:00.000Z"),
        status: FinancialRecordStatus.CLEARED,
        type: FinancialRecordType.OUTGO,
        financialConcept: {
          affectsCashFlow: true,
          affectsResult: true,
          affectsBalance: false,
        },
        costCenter: { costCenterId: COST_CENTER_ID, name: "Cost Center" },
        availabilityAccount: {
          availabilityAccountId: ACCOUNT_BANK_ID,
          accountName: ACCOUNT_BANK_ID,
          accountType: AccountType.BANK,
          symbol: "R$",
        },
      },
      {
        financialRecordId: "urn:financialRecord:double-rebuild-2",
        churchId: CHURCH_ID,
        amount: 200,
        date: new Date("2026-10-15T00:00:00.000Z"),
        status: FinancialRecordStatus.CLEARED,
        type: FinancialRecordType.OUTGO,
        financialConcept: {
          affectsCashFlow: true,
          affectsResult: true,
          affectsBalance: false,
        },
        costCenter: { costCenterId: COST_CENTER_ID, name: "Cost Center" },
        availabilityAccount: {
          availabilityAccountId: ACCOUNT_BANK_ID,
          accountName: ACCOUNT_BANK_ID,
          accountType: AccountType.BANK,
          symbol: "R$",
        },
      },
    ])

    await Promise.all([
      AvailabilityAccountMasterMongoRepository.getInstance().rebuildAvailabilityAccountsMaster(
        {
          churchId: CHURCH_ID,
          year: 2026,
          month: 10,
        }
      ),
      AvailabilityAccountMasterMongoRepository.getInstance().rebuildAvailabilityAccountsMaster(
        {
          churchId: CHURCH_ID,
          year: 2026,
          month: 10,
        }
      ),
      CostCenterMasterMongoRepository.getInstance().rebuildCostCentersMaster({
        churchId: CHURCH_ID,
        year: 2026,
        month: 10,
      }),
      CostCenterMasterMongoRepository.getInstance().rebuildCostCentersMaster({
        churchId: CHURCH_ID,
        year: 2026,
        month: 10,
      }),
    ])

    expect(
      await getMaster(ACCOUNT_BANK_ID, { year: 2026, month: 10 })
    ).toMatchObject({
      totalOutput: 500,
    })
    expect(
      await getCostCenterMaster(COST_CENTER_ID, { year: 2026, month: 10 })
    ).toMatchObject({
      total: 500,
    })
    expect(
      await db.collection("availability_accounts_master").countDocuments({
        availabilityAccountMasterId: `10-2026-${ACCOUNT_BANK_ID}`,
      })
    ).toBe(1)
    expect(
      await db.collection("cost_centers_master").countDocuments({
        costCenterMasterId: `10-2026-${COST_CENTER_ID}-R$`,
      })
    ).toBe(1)
  })

  it("rolls back availability master rebuilds when a write fails mid-transaction", async () => {
    const repo = AvailabilityAccountMasterMongoRepository.getInstance()
    const realCollection = await (repo as any).collection()
    await db.collection("availability_accounts_master").insertMany([
      {
        availabilityAccountMasterId: `10-2026-${ACCOUNT_BANK_ID}`,
        availabilityAccount: {
          availabilityAccountId: ACCOUNT_BANK_ID,
          accountName: ACCOUNT_BANK_ID,
          symbol: "R$",
        },
        churchId: CHURCH_ID,
        month: 10,
        year: 2026,
        totalInput: 0,
        totalOutput: 5,
      },
      {
        availabilityAccountMasterId: `10-2026-${ACCOUNT_CASH_ID}`,
        availabilityAccount: {
          availabilityAccountId: ACCOUNT_CASH_ID,
          accountName: ACCOUNT_CASH_ID,
          symbol: "R$",
        },
        churchId: CHURCH_ID,
        month: 10,
        year: 2026,
        totalInput: 0,
        totalOutput: 6,
      },
    ])
    await db.collection("financial_records").insertMany([
      {
        financialRecordId: "urn:financialRecord:rollback-availability-1",
        churchId: CHURCH_ID,
        amount: 100,
        date: new Date("2026-10-15T00:00:00.000Z"),
        status: FinancialRecordStatus.CLEARED,
        type: FinancialRecordType.OUTGO,
        financialConcept: { affectsCashFlow: true },
        availabilityAccount: {
          availabilityAccountId: ACCOUNT_BANK_ID,
          accountName: ACCOUNT_BANK_ID,
          accountType: AccountType.BANK,
          symbol: "R$",
        },
      },
      {
        financialRecordId: "urn:financialRecord:rollback-availability-2",
        churchId: CHURCH_ID,
        amount: 200,
        date: new Date("2026-10-15T00:00:00.000Z"),
        status: FinancialRecordStatus.CLEARED,
        type: FinancialRecordType.OUTGO,
        financialConcept: { affectsCashFlow: true },
        availabilityAccount: {
          availabilityAccountId: ACCOUNT_CASH_ID,
          accountName: ACCOUNT_CASH_ID,
          accountType: AccountType.CASH,
          symbol: "R$",
        },
      },
    ])
    let updates = 0
    const failingCollection = {
      updateOne: async (...args: any[]) => {
        updates++
        if (updates === 2) throw new Error("rebuild write failed")
        return (realCollection as any).updateOne(...args)
      },
      deleteMany: (...args: any[]) =>
        (realCollection as any).deleteMany(...args),
    }
    ;(repo as any).collection = async () => failingCollection
    try {
      await expect(
        repo.rebuildAvailabilityAccountsMaster({
          churchId: CHURCH_ID,
          year: 2026,
          month: 10,
        })
      ).rejects.toThrow("rebuild write failed")
    } finally {
      delete (repo as any).collection
    }

    expect(
      await db.collection("availability_accounts_master").findOne({
        availabilityAccountMasterId: `10-2026-${ACCOUNT_BANK_ID}`,
      })
    ).toMatchObject({ totalOutput: 5 })
    expect(
      await db.collection("availability_accounts_master").findOne({
        availabilityAccountMasterId: `10-2026-${ACCOUNT_CASH_ID}`,
      })
    ).toMatchObject({ totalOutput: 6 })
  })

  it("rolls back cost center master rebuilds when a write fails mid-transaction", async () => {
    const repo = CostCenterMasterMongoRepository.getInstance()
    const realCollection = await (repo as any).collection()
    await db.collection("cost_centers_master").insertMany([
      {
        costCenterMasterId: `10-2026-${COST_CENTER_ID}-R$`,
        churchId: CHURCH_ID,
        costCenter: {
          costCenterId: COST_CENTER_ID,
          costCenterName: "Cost Center",
        },
        month: 10,
        year: 2026,
        total: 5,
        lastMove: new Date("2026-10-01T00:00:00.000Z"),
        symbol: "R$",
      },
      {
        costCenterMasterId: "10-2026-cost-center-2-R$",
        churchId: CHURCH_ID,
        costCenter: {
          costCenterId: "cost-center-2",
          costCenterName: "Cost Center 2",
        },
        month: 10,
        year: 2026,
        total: 6,
        lastMove: new Date("2026-10-01T00:00:00.000Z"),
        symbol: "R$",
      },
    ])
    await db.collection("financial_records").insertMany([
      {
        financialRecordId: "urn:financialRecord:rollback-cc-1",
        churchId: CHURCH_ID,
        amount: 100,
        date: new Date("2026-10-15T00:00:00.000Z"),
        status: FinancialRecordStatus.CLEARED,
        type: FinancialRecordType.OUTGO,
        financialConcept: { affectsResult: true },
        costCenter: { costCenterId: COST_CENTER_ID, name: "Cost Center" },
        availabilityAccount: { symbol: "R$" },
      },
      {
        financialRecordId: "urn:financialRecord:rollback-cc-2",
        churchId: CHURCH_ID,
        amount: 200,
        date: new Date("2026-10-15T00:00:00.000Z"),
        status: FinancialRecordStatus.CLEARED,
        type: FinancialRecordType.OUTGO,
        financialConcept: { affectsResult: true },
        costCenter: { costCenterId: "cost-center-2", name: "Cost Center 2" },
        availabilityAccount: { symbol: "R$" },
      },
    ])
    let updates = 0
    const failingCollection = {
      updateOne: async (...args: any[]) => {
        updates++
        if (updates === 2) throw new Error("rebuild write failed")
        return (realCollection as any).updateOne(...args)
      },
      deleteMany: (...args: any[]) =>
        (realCollection as any).deleteMany(...args),
    }
    ;(repo as any).collection = async () => failingCollection
    try {
      await expect(
        repo.rebuildCostCentersMaster({
          churchId: CHURCH_ID,
          year: 2026,
          month: 10,
        })
      ).rejects.toThrow("rebuild write failed")
    } finally {
      delete (repo as any).collection
    }

    expect(
      await db.collection("cost_centers_master").findOne({
        costCenterMasterId: `10-2026-${COST_CENTER_ID}-R$`,
      })
    ).toMatchObject({ total: 5 })
    expect(
      await db.collection("cost_centers_master").findOne({
        costCenterMasterId: "10-2026-cost-center-2-R$",
      })
    ).toMatchObject({ total: 6 })
  })

  it("deletes obsolete masters even when the aggregation returns no records", async () => {
    await db.collection("availability_accounts_master").insertMany([
      {
        availabilityAccountMasterId: `10-2026-${ACCOUNT_BANK_ID}`,
        availabilityAccount: {
          availabilityAccountId: ACCOUNT_BANK_ID,
          accountName: ACCOUNT_BANK_ID,
          symbol: "R$",
        },
        churchId: CHURCH_ID,
        month: 10,
        year: 2026,
        totalInput: 10,
        totalOutput: 0,
      },
      {
        availabilityAccountMasterId: `9-2026-${ACCOUNT_BANK_ID}`,
        availabilityAccount: {
          availabilityAccountId: ACCOUNT_BANK_ID,
          accountName: ACCOUNT_BANK_ID,
          symbol: "R$",
        },
        churchId: CHURCH_ID,
        month: 9,
        year: 2026,
        totalInput: 10,
        totalOutput: 0,
      },
    ])
    await db.collection("cost_centers_master").insertMany([
      {
        costCenterMasterId: `10-2026-${COST_CENTER_ID}-R$`,
        churchId: CHURCH_ID,
        costCenter: {
          costCenterId: COST_CENTER_ID,
          costCenterName: "Cost Center",
        },
        month: 10,
        year: 2026,
        total: 10,
        lastMove: new Date("2026-10-01T00:00:00.000Z"),
        symbol: "R$",
      },
      {
        costCenterMasterId: `9-2026-${COST_CENTER_ID}-R$`,
        churchId: CHURCH_ID,
        costCenter: {
          costCenterId: COST_CENTER_ID,
          costCenterName: "Cost Center",
        },
        month: 9,
        year: 2026,
        total: 10,
        lastMove: new Date("2026-09-01T00:00:00.000Z"),
        symbol: "R$",
      },
    ])

    await AvailabilityAccountMasterMongoRepository.getInstance().rebuildAvailabilityAccountsMaster(
      { churchId: CHURCH_ID, year: 2026, month: 10 }
    )
    await CostCenterMasterMongoRepository.getInstance().rebuildCostCentersMaster(
      { churchId: CHURCH_ID, year: 2026, month: 10 }
    )

    expect(
      await db.collection("availability_accounts_master").countDocuments({
        churchId: CHURCH_ID,
        year: 2026,
        month: 10,
      })
    ).toBe(0)
    expect(
      await db.collection("availability_accounts_master").countDocuments({
        churchId: CHURCH_ID,
        year: 2026,
        month: 9,
      })
    ).toBe(1)
    expect(
      await db.collection("cost_centers_master").countDocuments({
        churchId: CHURCH_ID,
        year: 2026,
        month: 10,
      })
    ).toBe(0)
    expect(
      await db.collection("cost_centers_master").countDocuments({
        churchId: CHURCH_ID,
        year: 2026,
        month: 9,
      })
    ).toBe(1)
  })
})
