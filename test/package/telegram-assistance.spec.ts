import { TelegramIncomeRegistrationError } from "@/package/chatbot/services/TelegramIncomeRegistration"
import { JPEG_RECEIPT_BASE64 } from "../fixtures/telegram-receipts"
import { describe, expect, it, jest } from "bun:test"
import { UnrecoverableError } from "bullmq"
import type Redis from "ioredis"
import {
  TelegramAssistanceJob,
  type TelegramAssistanceDependencies,
} from "@/package/chatbot/jobs/TelegramAssistance.job"
import { telegramFlowText } from "@/package/chatbot/localization/TelegramFlow.localization"
import type { GloriaAssistanceResponse } from "@/package/chatbot/services/GloriaAssistance.client"
import { GloriaAssistanceError } from "@/package/chatbot/services/GloriaAssistance.client"
import { TelegramPurchaseRegistrationError } from "@/package/chatbot/services/TelegramPurchaseRegistration"
import type {
  CatalogStep,
  TelegramAction,
  TelegramAttachment,
  TelegramAssistanceJobData,
  TelegramSession,
} from "@/package/chatbot/types/TelegramFlow.type"
import { TelegramExpenseRegistrationError } from "@/package/chatbot/services/TelegramExpenseRegistration"
import { AccountType } from "@/FinanceConfig/domain"
import { FinancialTools } from "@/package/chatbot/services/chatbot/FinancialTools"
import type { TelegramPendingOperation } from "@/package/chatbot/types/TelegramPendingOperation.type"

const RESULT_KEY = "telegram:assistance:state:v4:church-1:user-1:session-1"

const assistanceResult: GloriaAssistanceResponse = {
  requestId: "assistance-1",
  operationType: "PURCHASE" as const,
  status: "VALID" as const,
  purchase: {
    purchaseDate: "2026-01-10",
    currency: "BRL",
    total: "10.00",
    tax: "0.00",
    items: [
      {
        name: "Toner",
        quantity: "1",
        price: "10.00",
        total: "10.00",
      },
    ],
  },
  issues: [],
  financialConcept: {
    financialConceptId: "concept-1",
    status: "MATCHED",
  },
}

const expenseAssistanceResult: GloriaAssistanceResponse = {
  requestId: "assistance-expense-1",
  operationType: "EXPENSE",
  status: "VALID",
  expense: {
    date: "2026-09-17",
    currency: "BRL",
    amount: "20.00",
  },
  issues: [],
  financialConcept: {
    financialConceptId: "concept-1",
    status: "MATCHED",
  },
}

const cachedSuccess = JSON.stringify({
  version: 4,
  kind: "SUCCESS",
  result: assistanceResult,
  financialConcepts: [
    {
      financialConceptId: "concept-1",
      name: "Compra operativa",
    },
  ],
  notification: {
    status: "PENDING",
    updatedAt: 0,
    churchId: "church-1",
    userId: "user-1",
    chatId: "100",
    telegramUserId: "100",
    action: "PURCHASE",
    sessionId: "session-1",
    correlationId: "session-1",
    deliveryId: "assistance-1",
    lang: "es",
    deliveryType: "MESSAGE",
    message:
      "✅ Factura procesada correctamente (VALID)\nTotal: 10.00 BRL\nÍtems: 1\nConcepto: Compra operativa (MATCHED)",
  },
})

const cachedRegistered = (() => {
  const state = JSON.parse(cachedSuccess)
  return JSON.stringify({
    ...state,
    registration: { status: "REGISTERED", updatedAt: 1 },
    notification: { ...state.notification, status: "DELIVERED" },
  })
})()

const cachedExpenseSuccess = (() => {
  const state = JSON.parse(cachedSuccess)
  return JSON.stringify({
    ...state,
    result: expenseAssistanceResult,
    notification: {
      ...state.notification,
      action: "EXPENSE",
      message: "Gasto procesado correctamente",
    },
  })
})()

const session = (
  overrides: Partial<TelegramAssistanceJobData> = {}
): TelegramAssistanceJobData => ({
  churchId: "church-1",
  userId: "user-1",
  chatId: "100",
  telegramUserId: "100",
  sessionId: "session-1",
  requestId: "erp-request-1",
  correlationId: "session-1",
  jobId: "telegram-assistance-registration-session-1",
  action: "PURCHASE",
  lang: "es",
  country: "BR",
  stepIndex: 3,
  revision: 3,
  page: 0,
  options: [],
  ready: true,
  data: {
    costCenterId: "cost-1",
    availabilityAccountId: "account-1",
    description: "Compra de toner",
    attachments: [{ fileId: "file-1", mimeType: "image/jpeg", messageId: 5 }],
  },
  ...overrides,
})

const defaultConcepts = [{ id: "concept-1", label: "Compra operativa" }]

function fixture(
  options: {
    incomeMode?: "BANK" | "CASH"
    allowed?: boolean
    catalogIds?: Partial<Record<CatalogStep, string>>
    cached?: string | null
    concepts?: typeof defaultConcepts
    notify?: TelegramAssistanceDependencies["notify"]
    cacheWriteError?: Error
    cacheWriteErrors?: Error[]
    pendingOperation?: TelegramPendingOperation
    actionAvailable?: (action: TelegramAction) => boolean
    language?: TelegramAssistanceDependencies["language"]
    catalogs?: TelegramAssistanceDependencies["catalogs"]
  } = {}
) {
  const messages: string[] = []
  const ids = {
    COST_CENTER: "cost-1",
    AVAILABILITY_ACCOUNT: "account-1",
    FINANCIAL_CONCEPT: "concept-1",
    ...options.catalogIds,
  }
  const downloadFile = jest.fn(async (file: TelegramAttachment) => ({
    mimeType: file.mimeType,
    data: options.incomeMode ? JPEG_RECEIPT_BASE64 : "BASE64",
  }))
  const generate = jest.fn(async () => assistanceResult)
  let cachedValue = options.cached ?? null
  let cacheWriteAttempt = 0
  const cache = {
    get: jest.fn(async () => cachedValue),
    set: jest.fn(async (_key: string, value: string, ...args: unknown[]) => {
      const configuredError =
        options.cacheWriteErrors?.[cacheWriteAttempt++] ??
        options.cacheWriteError
      if (configuredError) throw configuredError
      if (args.includes("NX") && cachedValue != null) return null
      cachedValue = value
      return "OK"
    }),
    eval: jest.fn(
      async (
        _script: string,
        _keyCount: number,
        _key: string,
        expectedRaw: string,
        nextRaw: string,
        _ttl: string
      ) => {
        if (cachedValue == null || cachedValue !== expectedRaw) return 0
        cachedValue = nextRaw
        return 1
      }
    ),
  }
  const isFinalAttempt = jest.fn(async () => false)
  const can = jest.fn(async () => options.allowed ?? true)

  const createPendingOperation = jest.fn(async () => true)
  const getPendingOperation = jest.fn(async () => options.pendingOperation)
  const sendOptions = jest.fn(async (_chatId: string, message: string) => {
    messages.push(message)
  })
  const sendTelegramMessage = jest.fn(
    async (_chatId: string, message: string) => {
      messages.push(message)
    }
  )
  const notify =
    options.notify ??
    jest.fn(async (payload: { message: string }) => {
      messages.push(payload.message)
      return { queued: false, confirmed: true }
    })
  const purchaseRegistration = {
    execute: jest.fn(async () => ({
      purchase: {},
      financialConceptName: "Compra operativa",
      costCenterName: "Cost Center",
      availabilityAccountName: "Account",
      currencySymbol: "R$",
    })),
  }
  const expenseRegistration = {
    execute: jest.fn(async () => ({
      financialRecord: {},
      financialConceptName: "Combustible",
      costCenterName: "Administración",
      availabilityAccountName: "Banco de Venezuela",
      currencySymbol: "Bs",
    })),
  }

  const incomeRegistration = {
    execute: jest.fn(async () => ({
      financialRecord: {
        getDate: () => new Date("2026-01-12"),
        getAmount: () => 200,
        getAvailabilityAccount: () => ({ accountName: "Caja", symbol: "Bs" }),
        getFinancialConcept: () => ({ getName: () => "Oferta" }),
      },
    })),
  }
  const deps = {
    incomeRegistration,
    language: options.language ?? {
      resolve: async () => ({
        lang: "es",
        country: "BR",
        timezone: "America/Sao_Paulo",
      }),
    },
    bot: {
      sendTelegramMessage,
      sendOptions,
      downloadFile,
    },
    access: { resolve: jest.fn(async () => undefined), can },
    catalogs: options.catalogs ?? {
      list: jest.fn(
        async (_churchId: string, _action: string, step: CatalogStep) => {
          if (step === "FINANCIAL_CONCEPT") {
            return options.concepts ?? defaultConcepts
          }
          return [
            { id: ids[step], label: step, incomeMode: options.incomeMode },
          ]
        }
      ),
    },
    assistance: { generate },
    cache: cache as unknown as Pick<Redis, "get" | "set">,
    isFinalAttempt,
    notify,
    purchaseRegistration,
    expenseRegistration,
    ...(options.actionAvailable
      ? { isActionAvailable: options.actionAvailable }
      : {}),
    pendingOperations: {
      get: getPendingOperation,
      create: createPendingOperation,
      run: jest.fn(
        async (
          _id: string,
          handler: (op: any, save: (op: any) => Promise<void>) => Promise<void>
        ) => handler(undefined, async () => {})
      ),
    },
  }

  return {
    incomeRegistration,
    job: new TelegramAssistanceJob(
      deps as unknown as Partial<TelegramAssistanceDependencies>
    ),
    messages,
    downloadFile,
    generate,
    cache,
    can,
    isFinalAttempt,
    createPendingOperation,
    getPendingOperation,
    sendOptions,
    sendTelegramMessage,
    notify,
    purchaseRegistration,
    expenseRegistration,
  }
}

const enableExpense = (action: TelegramAction) => action !== "INCOME"

const expenseCachedState = (
  result: GloriaAssistanceResponse,
  overrides: {
    registration?: { status: "REGISTERED" | "FAILED"; updatedAt: number }
    notification?: Record<string, unknown>
  } = {}
) =>
  JSON.stringify({
    version: 4,
    kind: "SUCCESS",
    result,
    financialConcepts: [
      { financialConceptId: "concept-1", name: "Combustible" },
    ],
    ...(overrides.registration ? { registration: overrides.registration } : {}),
    notification: {
      status: "PENDING",
      updatedAt: 0,
      churchId: "church-1",
      userId: "user-1",
      chatId: "100",
      telegramUserId: "100",
      action: "EXPENSE",
      sessionId: "session-1",
      correlationId: "session-1",
      deliveryId: "assistance-expense-1",
      lang: "es",
      deliveryType: "MESSAGE",
      message: "Gasto procesado",
      ...overrides.notification,
    },
  })

const expenseSession = (
  overrides: Partial<TelegramAssistanceJobData> = {}
): TelegramAssistanceJobData =>
  session({
    action: "EXPENSE",
    data: {
      costCenterId: "cost-1",
      availabilityAccountId: "account-1",
      description: "Combustible",
      attachments: [
        { fileId: "expense-file", mimeType: "image/jpeg", messageId: 5 },
      ],
    },
    ...overrides,
  })

describe("TelegramAssistanceJob", () => {
  it("honors an explicitly disabled EXPENSE before downloading or calling Assistance", async () => {
    const disabled = fixture({
      actionAvailable: (action) => action !== "EXPENSE",
    })
    await disabled.job.handle(
      session({
        action: "EXPENSE",
        data: {
          costCenterId: "cost-1",
          availabilityAccountId: "account-1",
          description: "Abastecimento",
          attachments: [
            { fileId: "expense-file", mimeType: "image/jpeg", messageId: 5 },
          ],
        },
      })
    )

    expect(disabled.downloadFile).not.toHaveBeenCalled()
    expect(disabled.generate).not.toHaveBeenCalled()
    expect(disabled.purchaseRegistration.execute).not.toHaveBeenCalled()
    expect(disabled.messages.at(-1)).toBe(telegramFlowText("es").notAvailable)
  })

  it("honors an explicitly disabled EXPENSE before classifying a result", async () => {
    for (const status of ["MATCHED", "UNDEFINED", "ERROR"] as const) {
      const f = fixture({ actionAvailable: (action) => action !== "EXPENSE" })
      f.generate.mockResolvedValueOnce({
        ...expenseAssistanceResult,
        financialConcept:
          status === "MATCHED"
            ? { financialConceptId: "concept-1", status }
            : { financialConceptId: null, status },
      })

      await f.job.handle(
        session({
          action: "EXPENSE",
          data: {
            costCenterId: "cost-1",
            availabilityAccountId: "account-1",
            description: "Abastecimento",
            attachments: [
              { fileId: "expense-file", mimeType: "image/jpeg", messageId: 5 },
            ],
          },
        })
      )

      expect(f.downloadFile).not.toHaveBeenCalled()
      expect(f.generate).not.toHaveBeenCalled()
      expect(f.purchaseRegistration.execute).not.toHaveBeenCalled()
      expect(f.createPendingOperation).not.toHaveBeenCalled()
      expect(f.messages.at(-1)).toBe(telegramFlowText("es").notAvailable)
    }
  })

  it("honors an explicitly disabled cached EXPENSE before reading its result", async () => {
    const f = fixture({
      cached: cachedExpenseSuccess,
      actionAvailable: (action) => action !== "EXPENSE",
    })

    await f.job.handle(
      session({
        action: "EXPENSE",
        data: {
          costCenterId: "cost-1",
          availabilityAccountId: "account-1",
          description: "Abastecimiento",
          attachments: [
            { fileId: "expense-file", mimeType: "image/jpeg", messageId: 5 },
          ],
        },
      })
    )

    expect(f.generate).not.toHaveBeenCalled()
    expect(f.downloadFile).not.toHaveBeenCalled()
    expect(f.purchaseRegistration.execute).not.toHaveBeenCalled()
    expect(f.messages.at(-1)).toBe(telegramFlowText("es").notAvailable)
  })

  it("honors an explicitly disabled EXPENSE before validating its images", async () => {
    const f = fixture({ actionAvailable: (action) => action !== "EXPENSE" })

    await f.job.handle(
      session({
        action: "EXPENSE",
        data: {
          costCenterId: "cost-1",
          availabilityAccountId: "account-1",
          description: "Abastecimiento",
          attachments: [
            { fileId: "expense-file-1", mimeType: "image/jpeg", messageId: 5 },
            { fileId: "expense-file-2", mimeType: "image/jpeg", messageId: 6 },
          ],
        },
      })
    )

    expect(f.downloadFile).not.toHaveBeenCalled()
    expect(f.generate).not.toHaveBeenCalled()
    expect(f.purchaseRegistration.execute).not.toHaveBeenCalled()
    expect(f.messages.at(-1)).toBe(telegramFlowText("es").notAvailable)
  })

  it("registers a fresh EXPENSE VALID + MATCHED with the expense service only", async () => {
    const f = fixture({
      actionAvailable: enableExpense,
      concepts: [{ id: "concept-1", label: "Combustible" }],
    })
    f.generate.mockResolvedValueOnce(expenseAssistanceResult)

    await f.job.handle(expenseSession())

    expect(f.downloadFile).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: "expense-file" })
    )
    expect(f.generate).toHaveBeenCalledWith(
      expect.objectContaining({
        operationType: "EXPENSE",
        description: "Combustible",
        images: ["BASE64"],
        financialConcepts: [
          { financialConceptId: "concept-1", name: "Combustible" },
        ],
      })
    )
    expect(f.expenseRegistration.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "EXPENSE",
        response: expenseAssistanceResult,
        description: "Combustible",
        attachments: [
          { fileId: "expense-file", mimeType: "image/jpeg", messageId: 5 },
        ],
      })
    )
    expect(f.purchaseRegistration.execute).not.toHaveBeenCalled()
    const message = f.messages.at(-1)!
    expect(message).toContain("✅ Gasto registrado correctamente")
    expect(message).toContain("Fecha: 17/09/2026")
    expect(message).toContain("Importe: Bs 20.00")
    expect(message).toContain("Concepto: Combustible")
    expect(message).toContain("Centro de costo: Administración")
    expect(message).toContain("Cuenta: Banco de Venezuela")
    expect(message.toLowerCase()).not.toContain("compra")
    const stored = JSON.parse((await f.cache.get(RESULT_KEY))!)
    expect(stored.registration.status).toBe("REGISTERED")
    expect(stored.notification).toEqual(
      expect.objectContaining({
        action: "EXPENSE",
        deliveryId: "assistance-expense-1:registered",
        status: "DELIVERED",
      })
    )
  })

  it("does not confirm an EXPENSE before its registration resolves", async () => {
    const f = fixture({
      actionAvailable: enableExpense,
      concepts: [{ id: "concept-1", label: "Combustible" }],
    })
    f.generate.mockResolvedValueOnce(expenseAssistanceResult)
    let resolveRegistration!: (value: unknown) => void
    f.expenseRegistration.execute.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRegistration = resolve
        })
    )

    const handling = f.job.handle(expenseSession())
    for (
      let attempt = 0;
      attempt < 50 && f.expenseRegistration.execute.mock.calls.length === 0;
      attempt++
    ) {
      await new Promise((resolve) => setTimeout(resolve, 0))
    }

    expect(f.expenseRegistration.execute).toHaveBeenCalledTimes(1)
    expect(f.messages).toHaveLength(0)
    const pendingState = JSON.parse((await f.cache.get(RESULT_KEY))!)
    expect(pendingState.registration).toBeUndefined()
    expect(pendingState.notification.status).toBe("PENDING")

    resolveRegistration({
      financialRecord: {},
      financialConceptName: "Combustible",
      costCenterName: "Administración",
      availabilityAccountName: "Banco de Venezuela",
      currencySymbol: "Bs",
    })
    await handling

    expect(f.messages.at(-1)).toContain("✅ Gasto registrado correctamente")
    expect(f.purchaseRegistration.execute).not.toHaveBeenCalled()
  })

  it("registers a cached EXPENSE VALID + MATCHED without calling Assistance again", async () => {
    const f = fixture({
      actionAvailable: enableExpense,
      cached: expenseCachedState(expenseAssistanceResult),
    })

    await f.job.handle(expenseSession())

    expect(f.generate).not.toHaveBeenCalled()
    expect(f.downloadFile).not.toHaveBeenCalled()
    expect(f.expenseRegistration.execute).toHaveBeenCalledTimes(1)
    expect(f.purchaseRegistration.execute).not.toHaveBeenCalled()
    expect(f.messages.at(-1)).toContain("✅ Gasto registrado correctamente")
    expect(f.messages.at(-1)).toContain("Bs 20.00")
  })

  it("does not register or request selection for invalid EXPENSE extractions", async () => {
    for (const status of [
      "INVALID",
      "INCOMPLETE",
      "REVIEW_REQUIRED",
    ] as const) {
      const f = fixture({
        actionAvailable: enableExpense,
        concepts: [{ id: "concept-1", label: "Combustible" }],
      })
      f.generate.mockResolvedValueOnce({
        ...expenseAssistanceResult,
        status,
        expense: null,
        issues: [
          { code: "DOCUMENT", field: "/expense/amount", message: "bad" },
        ],
        financialConcept: {
          financialConceptId: null,
          status: "NOT_EVALUATED",
        },
      } as GloriaAssistanceResponse)

      await f.job.handle(expenseSession())

      expect(f.expenseRegistration.execute).not.toHaveBeenCalled()
      expect(f.purchaseRegistration.execute).not.toHaveBeenCalled()
      const stored = JSON.parse((await f.cache.get(RESULT_KEY))!)
      expect(stored.pendingOperation).toBeUndefined()
      expect(stored.notification.deliveryType).toBe("MESSAGE")
      expect(stored.notification.message).toContain(status)
      expect(stored.notification.message.toLowerCase()).not.toContain("compra")
    }
  })

  it("validates the single-image rule for EXPENSE with availability enabled in tests", async () => {
    const f = fixture({
      actionAvailable: enableExpense,
      concepts: [{ id: "concept-1", label: "Combustible" }],
    })

    await f.job.handle(
      expenseSession({
        data: {
          costCenterId: "cost-1",
          availabilityAccountId: "account-1",
          description: "Combustible",
          attachments: [
            { fileId: "expense-file-1", mimeType: "image/jpeg", messageId: 5 },
            { fileId: "expense-file-2", mimeType: "image/jpeg", messageId: 6 },
          ],
        },
      })
    )

    expect(f.downloadFile).not.toHaveBeenCalled()
    expect(f.generate).not.toHaveBeenCalled()
    expect(f.expenseRegistration.execute).not.toHaveBeenCalled()
    expect(f.purchaseRegistration.execute).not.toHaveBeenCalled()
    expect(f.messages.at(-1)).toBe(telegramFlowText("es").rejected)
  })

  it("notifies the EXPENSE registration failure category without registering again", async () => {
    const f = fixture({
      actionAvailable: enableExpense,
      cached: expenseCachedState(expenseAssistanceResult),
    })
    f.expenseRegistration.execute.mockRejectedValueOnce(
      new TelegramExpenseRegistrationError(
        "period",
        false,
        "Financial month is unavailable"
      )
    )

    await f.job.handle(expenseSession())

    expect(f.expenseRegistration.execute).toHaveBeenCalledTimes(1)
    expect(f.purchaseRegistration.execute).not.toHaveBeenCalled()
    expect(f.messages.at(-1)).toContain(
      telegramFlowText("es").expenseRegistrationPeriod
    )
    const stored = JSON.parse((await f.cache.get(RESULT_KEY))!)
    expect(stored.registration).toEqual(
      expect.objectContaining({ status: "FAILED", category: "period" })
    )
    expect(stored.notification.deliveryId).toBe(
      "assistance-expense-1:registration-failed"
    )
  })

  it("retains the cached EXPENSE extraction on technical registration failure and does not claim no record exists", async () => {
    const f = fixture({
      actionAvailable: enableExpense,
      cached: expenseCachedState(expenseAssistanceResult),
    })
    f.expenseRegistration.execute.mockRejectedValue(
      new TelegramExpenseRegistrationError(
        "technical",
        true,
        "Expense registration failed",
        new Error("commit outcome unknown")
      )
    )

    await expect(f.job.handle(expenseSession())).rejects.toThrow(
      "Expense registration failed"
    )
    expect(f.messages).toHaveLength(0)

    f.isFinalAttempt.mockResolvedValueOnce(true)
    await f.job.handle(expenseSession())

    expect(f.messages.at(-1)).toContain(
      "No se pudo confirmar el registro del gasto"
    )
    expect(f.messages.at(-1)).toContain("Verifica el movimiento")
    expect(f.messages.at(-1)).not.toContain("No se registró")
    const stored = JSON.parse((await f.cache.get(RESULT_KEY))!)
    expect(stored.kind).toBe("SUCCESS")
    expect(stored.registration).toBeUndefined()
  })

  it("recovers an EXPENSE after Redis state persistence fails using the idempotent service", async () => {
    const f = fixture({
      actionAvailable: enableExpense,
      cached: expenseCachedState(expenseAssistanceResult),
      cacheWriteErrors: [new Error("Redis registration state timeout")],
    })

    await expect(f.job.handle(expenseSession())).rejects.toThrow(
      "Redis registration state timeout"
    )
    expect(f.expenseRegistration.execute).toHaveBeenCalledTimes(1)
    expect(f.generate).not.toHaveBeenCalled()

    await f.job.handle(expenseSession())

    expect(f.expenseRegistration.execute).toHaveBeenCalledTimes(2)
    expect(f.generate).not.toHaveBeenCalled()
    expect(f.messages.at(-1)).toContain("✅ Gasto registrado correctamente")
  })

  it("retries only the EXPENSE notification after a registered expense", async () => {
    const notify = jest
      .fn<NonNullable<TelegramAssistanceDependencies["notify"]>>()
      .mockRejectedValueOnce(new Error("notification queue unavailable"))
      .mockResolvedValueOnce({ queued: false, confirmed: true })
    const f = fixture({
      actionAvailable: enableExpense,
      cached: expenseCachedState(expenseAssistanceResult),
      notify,
    })

    await expect(f.job.handle(expenseSession())).rejects.toThrow(
      "notification queue unavailable"
    )
    expect(f.expenseRegistration.execute).toHaveBeenCalledTimes(1)
    const stored = JSON.parse((await f.cache.get(RESULT_KEY))!)
    expect(stored.registration.status).toBe("REGISTERED")
    expect(stored.notification.status).toBe("PENDING")

    await f.job.handle(expenseSession())

    expect(f.expenseRegistration.execute).toHaveBeenCalledTimes(1)
    expect(f.purchaseRegistration.execute).not.toHaveBeenCalled()
    expect(f.generate).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledTimes(2)
  })

  it("does not overwrite a concurrent REGISTERED EXPENSE with a failure", async () => {
    const f = fixture({
      actionAvailable: enableExpense,
      cached: expenseCachedState(expenseAssistanceResult),
    })
    f.expenseRegistration.execute.mockImplementationOnce(async () => {
      await f.cache.set(
        RESULT_KEY,
        expenseCachedState(expenseAssistanceResult, {
          registration: { status: "REGISTERED", updatedAt: 1 },
          notification: {
            status: "DELIVERED",
            deliveryId: "assistance-expense-1:registered",
          },
        })
      )
      throw new TelegramExpenseRegistrationError(
        "conflict",
        false,
        "Existing expense conflicts"
      )
    })

    await f.job.handle(expenseSession())

    const stored = JSON.parse((await f.cache.get(RESULT_KEY))!)
    expect(stored.registration.status).toBe("REGISTERED")
    expect(f.notify).not.toHaveBeenCalled()
    expect(f.purchaseRegistration.execute).not.toHaveBeenCalled()
  })

  it("retries a PURCHASE failure after a concurrent prompt delivery CAS loss", async () => {
    const f = fixture({ cached: cachedSuccess })
    f.purchaseRegistration.execute.mockRejectedValueOnce(
      new TelegramPurchaseRegistrationError(
        "catalog",
        false,
        "Purchase catalog is inactive"
      )
    )
    const deliveredPrompt = JSON.parse(cachedSuccess)
    deliveredPrompt.notification.status = "DELIVERED"
    deliveredPrompt.notification.updatedAt = 2
    f.cache.eval.mockImplementationOnce(async () => {
      await f.cache.set(RESULT_KEY, JSON.stringify(deliveredPrompt))
      return 0
    })

    await f.job.handle(session())

    const stored = JSON.parse((await f.cache.get(RESULT_KEY))!)
    expect(stored.registration).toEqual(
      expect.objectContaining({ status: "FAILED", category: "catalog" })
    )
    expect(stored.notification.status).toBe("DELIVERED")
    expect(stored.notification.deliveryId).toBe(
      "assistance-1:registration-failed"
    )
    expect(f.notify).toHaveBeenCalledTimes(1)
    expect(f.generate).not.toHaveBeenCalled()
  })

  it("retries an EXPENSE failure after a concurrent prompt delivery CAS loss", async () => {
    const f = fixture({
      actionAvailable: enableExpense,
      cached: expenseCachedState(expenseAssistanceResult),
    })
    f.expenseRegistration.execute.mockRejectedValueOnce(
      new TelegramExpenseRegistrationError(
        "catalog",
        false,
        "Expense catalog is inactive"
      )
    )
    const deliveredPrompt = JSON.parse(
      expenseCachedState(expenseAssistanceResult)
    )
    deliveredPrompt.notification.status = "DELIVERED"
    deliveredPrompt.notification.updatedAt = 2
    f.cache.eval.mockImplementationOnce(async () => {
      await f.cache.set(RESULT_KEY, JSON.stringify(deliveredPrompt))
      return 0
    })

    await f.job.handle(expenseSession())

    const stored = JSON.parse((await f.cache.get(RESULT_KEY))!)
    expect(stored.registration).toEqual(
      expect.objectContaining({ status: "FAILED", category: "catalog" })
    )
    expect(stored.notification.status).toBe("DELIVERED")
    expect(stored.notification.deliveryId).toBe(
      "assistance-expense-1:registration-failed"
    )
    expect(f.notify).toHaveBeenCalledTimes(1)
    expect(f.generate).not.toHaveBeenCalled()
  })

  it("recovers the notification for a concurrent REGISTERED state after CAS loss", async () => {
    const f = fixture({ cached: cachedSuccess })
    f.purchaseRegistration.execute.mockRejectedValueOnce(
      new TelegramPurchaseRegistrationError(
        "conflict",
        false,
        "Purchase operation already exists"
      )
    )
    const registeredPending = JSON.parse(cachedRegistered)
    registeredPending.notification.status = "PENDING"
    f.cache.eval.mockImplementationOnce(async () => {
      await f.cache.set(RESULT_KEY, JSON.stringify(registeredPending))
      return 0
    })

    await f.job.handle(session())

    const stored = JSON.parse((await f.cache.get(RESULT_KEY))!)
    expect(stored.registration.status).toBe("REGISTERED")
    expect(stored.notification.status).toBe("DELIVERED")
    expect(f.notify).toHaveBeenCalledTimes(1)
    expect(f.purchaseRegistration.execute).toHaveBeenCalledTimes(1)
  })

  it("recovers the notification for a concurrent FAILED state after CAS loss", async () => {
    const f = fixture({
      actionAvailable: enableExpense,
      cached: expenseCachedState(expenseAssistanceResult),
    })
    f.expenseRegistration.execute.mockRejectedValueOnce(
      new TelegramExpenseRegistrationError(
        "catalog",
        false,
        "Expense operation failed"
      )
    )
    const failedPending = JSON.parse(
      expenseCachedState(expenseAssistanceResult, {
        registration: { status: "FAILED", category: "period", updatedAt: 1 },
        notification: {
          status: "PENDING",
          deliveryId: "assistance-expense-1:registration-failed",
          message: "No se pudo registrar el gasto",
        },
      })
    )
    f.cache.eval.mockImplementationOnce(async () => {
      await f.cache.set(RESULT_KEY, JSON.stringify(failedPending))
      return 0
    })

    await f.job.handle(expenseSession())

    const stored = JSON.parse((await f.cache.get(RESULT_KEY))!)
    expect(stored.registration).toEqual(
      expect.objectContaining({ status: "FAILED", category: "period" })
    )
    expect(stored.notification.status).toBe("DELIVERED")
    expect(f.notify).toHaveBeenCalledTimes(1)
    expect(f.expenseRegistration.execute).toHaveBeenCalledTimes(1)
  })

  it("exhausts bounded registration failure CAS attempts without reporting success", async () => {
    const f = fixture({
      actionAvailable: enableExpense,
      cached: expenseCachedState(expenseAssistanceResult),
    })
    f.expenseRegistration.execute.mockRejectedValueOnce(
      new TelegramExpenseRegistrationError(
        "catalog",
        false,
        "Expense catalog is inactive"
      )
    )
    f.cache.eval.mockImplementation(async () => 0)
    f.isFinalAttempt.mockResolvedValueOnce(true)

    await expect(f.job.handle(expenseSession())).rejects.toMatchObject({
      name: "UnrecoverableError",
    })

    expect(f.cache.eval).toHaveBeenCalledTimes(3)
    expect(f.notify).not.toHaveBeenCalled()
    expect(f.messages.at(-1)).toContain("Verifica el movimiento")
    const stored = JSON.parse((await f.cache.get(RESULT_KEY))!)
    expect(stored.registration).toBeUndefined()
    expect(f.expenseRegistration.execute).toHaveBeenCalledTimes(1)
  })

  it("checks a definitive REGISTERED state after the third CAS loss without a fourth write", async () => {
    const f = fixture({ cached: cachedSuccess })
    f.purchaseRegistration.execute.mockRejectedValueOnce(
      new TelegramPurchaseRegistrationError(
        "conflict",
        false,
        "Purchase operation already exists"
      )
    )
    let casAttempts = 0
    f.cache.eval.mockImplementation(async () => {
      casAttempts++
      if (casAttempts === 3) {
        await f.cache.set(RESULT_KEY, cachedRegistered)
      }
      return 0
    })

    await f.job.handle(session())

    expect(f.cache.eval).toHaveBeenCalledTimes(3)
    const stored = JSON.parse((await f.cache.get(RESULT_KEY))!)
    expect(stored.registration.status).toBe("REGISTERED")
    expect(f.notify).not.toHaveBeenCalled()
    expect(f.purchaseRegistration.execute).toHaveBeenCalledTimes(1)
  })

  it("recovers a registration failure when Redis fails during state reload", async () => {
    const f = fixture({
      actionAvailable: enableExpense,
      cached: expenseCachedState(expenseAssistanceResult),
    })
    f.expenseRegistration.execute.mockRejectedValueOnce(
      new TelegramExpenseRegistrationError(
        "catalog",
        false,
        "Expense catalog is inactive"
      )
    )
    f.cache.get
      .mockResolvedValueOnce(expenseCachedState(expenseAssistanceResult))
      .mockRejectedValueOnce(new Error("Redis read timeout"))

    await expect(f.job.handle(expenseSession())).rejects.toThrow(
      "Telegram Assistance recovery could not be completed"
    )
    expect(f.notify).not.toHaveBeenCalled()
    expect(f.expenseRegistration.execute).toHaveBeenCalledTimes(1)
  })

  it("ignores historical EXPENSE jobs and rejects mismatched continuation types", async () => {
    const historical = fixture({
      actionAvailable: enableExpense,
      cached: expenseCachedState(expenseAssistanceResult),
    })
    await historical.job.handle(
      expenseSession({ jobId: "telegram-assistance-session-1" })
    )
    expect(historical.expenseRegistration.execute).not.toHaveBeenCalled()
    expect(historical.purchaseRegistration.execute).not.toHaveBeenCalled()
    expect(historical.generate).not.toHaveBeenCalled()

    const mismatch = fixture({ actionAvailable: enableExpense })
    await expect(
      mismatch.job.handle(
        expenseSession({ jobId: "telegram-purchase-registration-session-1" })
      )
    ).rejects.toThrow()
    expect(mismatch.expenseRegistration.execute).not.toHaveBeenCalled()
    expect(mismatch.purchaseRegistration.execute).not.toHaveBeenCalled()
    expect(mismatch.generate).not.toHaveBeenCalled()
  })

  it("rejects cached extraction identity mismatches before registration", async () => {
    const f = fixture({
      actionAvailable: enableExpense,
      cached: cachedSuccess,
    })

    await expect(f.job.handle(expenseSession())).rejects.toThrow(
      "Telegram Assistance recovery could not be completed"
    )
    expect(f.expenseRegistration.execute).not.toHaveBeenCalled()
    expect(f.purchaseRegistration.execute).not.toHaveBeenCalled()
    expect(f.generate).not.toHaveBeenCalled()
  })

  it("loads purchase concepts and sends one Assistance request", async () => {
    const f = fixture()

    await f.job.handle(session())

    expect(f.downloadFile).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: "file-1" })
    )
    expect(f.generate).toHaveBeenCalledWith({
      requestId: "erp-request-1",
      correlationId: "session-1",
      operationType: "PURCHASE",
      lang: "es",
      country: "BR",
      description: "Compra de toner",
      financialConcepts: [
        { financialConceptId: "concept-1", name: "Compra operativa" },
      ],
      images: ["BASE64"],
    })
    expect(f.cache.set).toHaveBeenCalledWith(
      RESULT_KEY,
      expect.stringContaining('"kind":"SUCCESS"'),
      "EX",
      172800
    )
    const message = f.messages.at(-1)!
    expect(message).toContain("Compra registrada")
    expect(message).toContain("R$ 10.00")
    expect(message).toContain("Compra operativa")
  })

  it("reports the extraction status and issues to the user", async () => {
    const f = fixture()
    f.generate.mockResolvedValueOnce({
      ...assistanceResult,
      status: "REVIEW_REQUIRED",
      financialConcept: {
        financialConceptId: null,
        status: "NOT_EVALUATED",
      },
      issues: [
        {
          code: "TOTAL_MISMATCH",
          field: "/total",
          message: "El total no coincide con los ítems",
        },
      ],
    })

    await f.job.handle(session())

    const message = f.messages.at(-1)!
    expect(message).toContain("REVIEW_REQUIRED")
    expect(message).toContain("10.00 BRL")
    expect(message).toContain("no evaluado (NOT_EVALUATED)")
    expect(message).toContain("Incidencias: 1")
    expect(message).toContain("El total no coincide con los ítems")
  })

  it("prompts for manual concept selection when classification is UNDEFINED", async () => {
    const f = fixture()
    f.generate.mockResolvedValueOnce({
      ...assistanceResult,
      financialConcept: {
        financialConceptId: null,
        status: "UNDEFINED",
      },
    })

    await f.job.handle(session())

    expect(f.createPendingOperation).not.toHaveBeenCalled()
    expect(f.sendOptions).not.toHaveBeenCalled()
    expect(
      JSON.parse((await f.cache.get(RESULT_KEY))!).pendingOperation
    ).toEqual(expect.objectContaining({ status: "PENDING" }))
    expect(JSON.parse((await f.cache.get(RESULT_KEY))!).notification).toEqual(
      expect.objectContaining({
        deliveryType: "MANUAL_CONCEPT_PROMPT",
        lang: "es",
      })
    )
    const prompt = f.messages.at(-1)!
    expect(prompt).toContain("Compra procesada correctamente")
    expect(prompt).toContain(
      "No pude identificar automáticamente el concepto financiero"
    )
  })

  it("keeps the attachment order and sends raw base64 images", async () => {
    const f = fixture()

    await f.job.handle(
      session({
        lang: "pt-BR",
        country: "VE",
        data: {
          costCenterId: "cost-1",
          availabilityAccountId: "account-1",
          description: "Compra de toner",
          attachments: [
            { fileId: "photo", mimeType: "image/png", messageId: 5 },
            { fileId: "invoice", mimeType: "image/jpeg", messageId: 6 },
          ],
        },
      })
    )

    expect(f.downloadFile.mock.calls.map(([file]) => file.fileId)).toEqual([
      "photo",
      "invoice",
    ])
    expect(f.generate).toHaveBeenCalledWith(
      expect.objectContaining({
        lang: "pt-BR",
        country: "VE",
        images: ["BASE64", "BASE64"],
      })
    )
  })

  it("reuses a stored result without calling Assistance again", async () => {
    const f = fixture({ cached: cachedSuccess })

    await f.job.handle(session())

    expect(f.generate).not.toHaveBeenCalled()
    expect(f.downloadFile).not.toHaveBeenCalled()
    expect(f.cache.eval).toHaveBeenCalled()
    expect(
      JSON.parse((await f.cache.get(RESULT_KEY))!).notification.status
    ).toBe("DELIVERED")
    const message = f.messages.at(-1)!
    expect(message).toContain("Compra registrada")
    expect(message).toContain("Compra operativa")
  })

  it("does not auto-register a job created before registration activation", async () => {
    const f = fixture({ cached: cachedSuccess })

    await f.job.handle(session({ jobId: "telegram-assistance-session-1" }))

    expect(f.purchaseRegistration.execute).not.toHaveBeenCalled()
    expect(f.generate).not.toHaveBeenCalled()
  })

  it("does not reactivate a historical job when its resolved selection is present", async () => {
    const f = fixture({
      cached: cachedSuccess,
      pendingOperation: {
        sessionId: "session-1",
        requestId: "assistance-1",
        operationType: "PURCHASE",
        churchId: "church-1",
        userId: "user-1",
        chatId: "100",
        telegramUserId: "100",
        costCenterId: "cost-1",
        availabilityAccountId: "account-1",
        description: "Compra de toner",
        attachments: [],
        assistanceResponse: assistanceResult,
        options: [{ id: "concept-1", label: "Compra operativa" }],
        selectedFinancialConcept: {
          id: "concept-1",
          name: "Compra operativa",
        },
        status: "RESOLVED",
        revision: 1,
        page: 0,
        createdAt: Date.now(),
        expiresAt: Date.now() + 60_000,
      },
    })

    await f.job.handle(session({ jobId: "telegram-assistance-session-1" }))

    expect(f.purchaseRegistration.execute).not.toHaveBeenCalled()
    expect(f.generate).not.toHaveBeenCalled()
  })

  it("does not invoke Assistance for a historical job without a cached extraction", async () => {
    const f = fixture()

    await f.job.handle(session({ jobId: "telegram-assistance-session-1" }))

    expect(f.purchaseRegistration.execute).not.toHaveBeenCalled()
    expect(f.generate).not.toHaveBeenCalled()
    expect(f.downloadFile).not.toHaveBeenCalled()
  })

  it("retries registration state persistence after a committed purchase", async () => {
    const f = fixture({
      cached: cachedSuccess,
      cacheWriteErrors: [new Error("Redis registration state timeout")],
    })

    await expect(f.job.handle(session())).rejects.toThrow(
      "Redis registration state timeout"
    )
    expect(f.purchaseRegistration.execute).toHaveBeenCalledTimes(1)
    expect(f.generate).not.toHaveBeenCalled()

    await f.job.handle(session())

    expect(f.purchaseRegistration.execute).toHaveBeenCalledTimes(2)
    expect(f.generate).not.toHaveBeenCalled()
    expect(f.messages.at(-1)).toContain("Compra registrada")
  })

  it("preserves the cached registered result when Redis recovery reads fail", async () => {
    const f = fixture({ cached: cachedSuccess })
    await f.job.handle(session())
    expect(f.purchaseRegistration.execute).toHaveBeenCalledTimes(1)
    const writesBeforeRecovery = f.cache.set.mock.calls.length
    f.cache.get.mockRejectedValueOnce(new Error("Redis read timeout"))

    await expect(f.job.handle(session())).rejects.toThrow(
      "Telegram Assistance recovery could not be completed"
    )
    expect(f.purchaseRegistration.execute).toHaveBeenCalledTimes(1)
    expect(f.generate).not.toHaveBeenCalled()
    expect(f.cache.set).toHaveBeenCalledTimes(writesBeforeRecovery)

    f.isFinalAttempt.mockResolvedValueOnce(true)
    f.cache.get.mockRejectedValueOnce(new Error("Redis read timeout"))
    await expect(f.job.handle(session())).rejects.toMatchObject({
      name: "UnrecoverableError",
    })
    expect(f.purchaseRegistration.execute).toHaveBeenCalledTimes(1)
    expect(f.messages.at(-1)).toContain("Verifica el movimiento")
  })

  it("preserves a registered result when authorization lookup fails", async () => {
    const f = fixture({ cached: cachedSuccess })
    await f.job.handle(session())
    expect(f.purchaseRegistration.execute).toHaveBeenCalledTimes(1)
    const writesBeforeRecovery = f.cache.set.mock.calls.length

    f.can.mockRejectedValueOnce(new Error("Mongo authorization timeout"))
    await expect(f.job.handle(session())).rejects.toThrow(
      "Telegram Assistance recovery could not be completed"
    )
    expect(f.purchaseRegistration.execute).toHaveBeenCalledTimes(1)
    expect(f.generate).not.toHaveBeenCalled()
    expect(f.cache.set).toHaveBeenCalledTimes(writesBeforeRecovery)

    f.isFinalAttempt.mockResolvedValueOnce(true)
    f.can.mockRejectedValueOnce(new Error("Mongo authorization timeout"))
    await expect(f.job.handle(session())).rejects.toMatchObject({
      name: "UnrecoverableError",
    })
    expect(f.purchaseRegistration.execute).toHaveBeenCalledTimes(1)
    expect(f.messages.at(-1)).toContain("Verifica el movimiento")
  })

  it("preserves a registered purchase when a permission denial notification fails", async () => {
    const f = fixture({ cached: cachedRegistered, allowed: false })
    f.sendTelegramMessage.mockRejectedValueOnce(new Error("Telegram down"))
    f.isFinalAttempt.mockResolvedValueOnce(true)

    await expect(f.job.handle(session())).rejects.toMatchObject({
      name: "UnrecoverableError",
    })

    expect(f.generate).not.toHaveBeenCalled()
    expect(f.purchaseRegistration.execute).not.toHaveBeenCalled()
    expect(f.notify).not.toHaveBeenCalled()
    const stored = JSON.parse((await f.cache.get(RESULT_KEY))!)
    expect(stored.kind).toBe("SUCCESS")
    expect(stored.registration.status).toBe("REGISTERED")
  })

  it("does not overwrite a registered purchase with a registration failure", async () => {
    const f = fixture({ cached: cachedSuccess })
    f.purchaseRegistration.execute.mockImplementationOnce(async () => {
      await f.cache.set(RESULT_KEY, cachedRegistered)
      throw new TelegramPurchaseRegistrationError(
        "conflict",
        false,
        "Purchase operation conflicts with stored data"
      )
    })

    await f.job.handle(session())

    const stored = JSON.parse((await f.cache.get(RESULT_KEY))!)
    expect(stored.kind).toBe("SUCCESS")
    expect(stored.registration.status).toBe("REGISTERED")
    expect(f.notify).not.toHaveBeenCalled()
  })

  it("uses the historical catalog when the active concept was deactivated", async () => {
    const f = fixture({ cached: cachedSuccess, concepts: [] })

    await f.job.handle(session())

    expect(f.generate).not.toHaveBeenCalled()
    expect(f.messages.at(-1)).toContain("Compra operativa")
  })

  it("rejects the operation when the permission was revoked", async () => {
    const f = fixture({ allowed: false })

    await f.job.handle(session())

    expect(f.generate).not.toHaveBeenCalled()
    expect(f.messages.at(-1)).toBe(telegramFlowText("es").rejected)
  })

  it("rejects the operation when a selected catalog entry is no longer active", async () => {
    const f = fixture({ catalogIds: { COST_CENTER: "other" } })

    await f.job.handle(session())

    expect(f.generate).not.toHaveBeenCalled()
    expect(f.messages.at(-1)).toBe(telegramFlowText("es").rejected)
  })

  function income(
    incomeMode: "CASH" | "BANK",
    status: "MATCHED" | "UNDEFINED" | "ERROR" = "MATCHED",
    fixtureOptions: Parameters<typeof fixture>[0] = {}
  ) {
    const cash = incomeMode === "CASH"
    const data = session({
      action: "INCOME",
      data: {
        incomeMode,
        availabilityAccountId: "account-1",
        description: "Oferta semanal",
        attachments: cash ? [] : session().data.attachments,
        ...(cash
          ? { receivedAmount: "200.00", receivedDate: "2026-01-12" }
          : {}),
      },
    })
    const f = fixture({
      incomeMode,
      actionAvailable: () => true,
      ...fixtureOptions,
    })
    const response: GloriaAssistanceResponse = {
      requestId: "ai-1",
      operationType: "INCOME",
      status: "VALID",
      issues: [],
      financialConcept: {
        status,
        financialConceptId: status === "MATCHED" ? "concept-1" : null,
      },
      ...(cash ? {} : { income: { date: "2026-01-12", amount: "200.000" } }),
    }
    f.generate.mockResolvedValue(response)
    return { ...f, data }
  }
  async function prepareResolvedIncomeContinuation(
    incomeMode: "CASH" | "BANK",
    status: "UNDEFINED" | "ERROR" = "UNDEFINED",
    fixtureOptions: Parameters<typeof fixture>[0] = {}
  ) {
    const f = income(incomeMode, status, fixtureOptions)
    await f.job.handle(f.data)
    const state = JSON.parse((await f.cache.get(RESULT_KEY))!)
    const resolved: TelegramPendingOperation = {
      ...state.pendingOperation,
      status: "RESOLVED",
      selectedFinancialConcept: { id: "concept-1", name: "Oferta" },
      updatedAt: Date.now(),
    }
    await f.cache.set(
      RESULT_KEY,
      JSON.stringify({ ...state, pendingOperation: resolved })
    )
    f.getPendingOperation.mockResolvedValue(resolved)
    const continuation: TelegramAssistanceJobData = {
      ...f.data,
      revision: resolved.revision,
      requestId: resolved.requestId,
      jobId: "telegram-income-registration-session-1",
      options: resolved.options,
      data: { ...f.data.data, financialConceptId: "concept-1" },
    }
    return { ...f, state, resolved, continuation }
  }
  it("honors an explicitly disabled INCOME before downloading or calling Assistance", async () => {
    const f = fixture({ actionAvailable: () => false })
    await f.job.handle(income("BANK").data)
    expect(f.messages.at(-1)).toBe(telegramFlowText("es").notAvailable)
    expect(f.generate).not.toHaveBeenCalled()
    expect(f.downloadFile).not.toHaveBeenCalled()
  })

  it.each([
    "telegram-assistance-session-1",
    "telegram-assistance-registration-other",
    "telegram-income-registration-other",
    "telegram-expense-registration-session-1",
  ])("rejects historical or mismatched INCOME job %s", async (jobId) => {
    const f = income("CASH")
    await expect(f.job.handle({ ...f.data, jobId })).rejects.toThrow()
    expect(f.generate).not.toHaveBeenCalled()
    expect(f.incomeRegistration.execute).not.toHaveBeenCalled()
  })
  it("rejects a changed account mode before downloading", async () => {
    const f = fixture({ incomeMode: "CASH", actionAvailable: () => true })
    await f.job.handle(income("BANK").data)
    expect(f.generate).not.toHaveBeenCalled()
    expect(f.downloadFile).not.toHaveBeenCalled()
    expect(f.messages.at(-1)).toBe(telegramFlowText("es").incomeFailure.catalog)
  })
  it.each([0, 201])(
    "rejects INCOME catalog with %i entries before extraction",
    async (count) => {
      const f = fixture({
        incomeMode: "BANK",
        actionAvailable: () => true,
        concepts: Array.from({ length: count }, (_, i) => ({
          id: String(i),
          label: "Oferta",
        })),
      })
      await f.job.handle(income("BANK").data)
      expect(f.generate).not.toHaveBeenCalled()
      expect(f.downloadFile).not.toHaveBeenCalled()
    }
  )
  it("retries a transient INCOME failure using the original response", async () => {
    const f = income("BANK")
    f.incomeRegistration.execute.mockRejectedValueOnce(
      new TelegramIncomeRegistrationError("technical", true, "timeout")
    )
    await expect(f.job.handle(f.data)).rejects.toThrow("timeout")
    await f.job.handle(f.data)
    expect(f.generate).toHaveBeenCalledTimes(1)
    expect(f.downloadFile).toHaveBeenCalledTimes(1)
    expect(f.incomeRegistration.execute).toHaveBeenCalledTimes(2)
  })
  it("stores terminal INCOME failure without a false confirmation", async () => {
    const f = income("CASH")
    f.incomeRegistration.execute.mockRejectedValueOnce(
      new TelegramIncomeRegistrationError("period", false, "closed")
    )
    await f.job.handle(f.data)
    await f.job.handle(f.data)
    expect(f.incomeRegistration.execute).toHaveBeenCalledTimes(1)
    expect(f.messages).toEqual([telegramFlowText("es").incomeFailure.period])
  })
  for (const mode of ["CASH", "BANK"] as const) {
    it(
      "registers matched " +
        mode +
        " and retries notification without repeating effects",
      async () => {
        const f = income(mode)
        f.notify.mockRejectedValueOnce(new Error("delivery unavailable"))
        await expect(f.job.handle(f.data)).rejects.toThrow()
        await f.job.handle(f.data)
        expect(f.generate).toHaveBeenCalledTimes(1)
        expect(f.downloadFile).toHaveBeenCalledTimes(mode === "CASH" ? 0 : 1)
        const request = f.generate.mock.calls[0]![0]
        expect(request.images).toEqual(
          mode === "CASH" ? [] : [JPEG_RECEIPT_BASE64]
        )
        expect(Object.keys(request).sort()).toEqual([
          "correlationId",
          "country",
          "description",
          "financialConcepts",
          "images",
          "lang",
          "operationType",
          "requestId",
        ])
        expect(f.incomeRegistration.execute).toHaveBeenCalledTimes(1)
        expect(f.messages.at(-1)).toContain("Bs 200.00")
      }
    )
    for (const classification of ["UNDEFINED", "ERROR"] as const)
      it(
        "resumes " +
          mode +
          " " +
          classification +
          " only from a resolved selection",
        async () => {
          const f = income(mode, classification)
          await f.job.handle(f.data)
          const state = JSON.parse((await f.cache.get())!)
          expect(state.pendingOperation).toMatchObject(f.data.data)
          expect(state.pendingOperation).not.toHaveProperty("costCenterId")
          expect(f.incomeRegistration.execute).not.toHaveBeenCalled()
          const op = {
            ...state.pendingOperation,
            status: "RESOLVED",
            selectedFinancialConcept: { id: "concept-1", name: "Oferta" },
          }
          await f.cache.set(
            RESULT_KEY,
            JSON.stringify({ ...state, pendingOperation: op })
          )
          f.getPendingOperation.mockResolvedValue(op)
          const continuation = {
            ...f.data,
            revision: op.revision,
            requestId: op.requestId,
            jobId: "telegram-income-registration-session-1",
            options: op.options,
            data: { ...f.data.data, financialConceptId: "concept-1" },
          }
          await f.job.handle(continuation)
          await f.job.handle(continuation)
          expect(f.incomeRegistration.execute).toHaveBeenCalledTimes(1)
          expect(f.incomeRegistration.execute).toHaveBeenCalledWith(
            expect.objectContaining({
              selectedFinancialConceptId: "concept-1",
              incomeMode: mode,
            })
          )
          for (const bad of [
            null,
            "{}",
            JSON.stringify({ ...state, result: assistanceResult }),
            JSON.stringify({
              ...state,
              result: { ...state.result, income: null },
            }),
          ]) {
            f.cache.get.mockResolvedValueOnce(bad)
            await expect(f.job.handle(continuation)).rejects.toThrow()
          }
          expect(f.generate).toHaveBeenCalledTimes(1)
          expect(f.incomeRegistration.execute).toHaveBeenCalledTimes(1)
        }
      )
  }
  it.each(["INVALID", "INCOMPLETE", "REVIEW_REQUIRED"])(
    "does not offer manual recovery for %s BANK evidence",
    async (status) => {
      const f = income("BANK")
      const result = {
        operationType: "INCOME",
        requestId: "ai",
        status,
        income:
          status === "REVIEW_REQUIRED"
            ? { date: "2026-01-01", amount: "200.00" }
            : null,
        financialConcept: { status: "NOT_EVALUATED", financialConceptId: null },
        issues: [{ field: "", message: "Invalid", code: "INVALID" }],
      }
      f.generate.mockResolvedValue(result)
      await f.job.handle(f.data)
      await f.job.handle(f.data)
      expect(f.generate).toHaveBeenCalledTimes(1)
      expect(f.incomeRegistration.execute).not.toHaveBeenCalled()
      const state = JSON.parse((await f.cache.get())!)
      expect(state.result).toEqual(result)
      expect(state).not.toHaveProperty("pendingOperation")
      expect(f.messages.at(-1)).toBe(
        telegramFlowText("es").incomeFailure.document
      )
    }
  )
  it("uses the cached income response after Redis fails following commit", async () => {
    const f = income("CASH")
    f.cache.eval.mockRejectedValueOnce(new Error("redis"))
    await expect(f.job.handle(f.data)).rejects.toThrow()
    expect(f.messages).toHaveLength(0)
    await f.job.handle(f.data)
    expect(f.generate).toHaveBeenCalledTimes(1)
    expect(f.incomeRegistration.execute).toHaveBeenCalledTimes(2)
    expect(f.messages.at(-1)).toContain("Ingreso registrado")
  })
  it("rejects a church outside the supported regions", async () => {
    const f = fixture()

    await f.job.handle(session({ country: "AR" }))

    expect(f.generate).not.toHaveBeenCalled()
    expect(f.messages.at(-1)).toBe(telegramFlowText("es").unsupportedRegion)
  })

  it("rejects a purchase without active purchase concepts", async () => {
    const f = fixture({ concepts: [] })

    await f.job.handle(session())

    expect(f.generate).not.toHaveBeenCalled()
    expect(f.messages.at(-1)).toBe(telegramFlowText("es").noConcepts)
  })

  it("rejects a purchase with too many purchase concepts", async () => {
    const concepts = Array.from({ length: 201 }, (_, index) => ({
      id: "concept-" + index,
      label: "Concept " + index,
    }))
    const f = fixture({ concepts })

    await f.job.handle(session())

    expect(f.generate).not.toHaveBeenCalled()
    expect(f.messages.at(-1)).toBe(telegramFlowText("es").rejected)
  })

  it("rejects a purchase with more attachments than the contract allows", async () => {
    const f = fixture()
    const attachments = Array.from({ length: 11 }, (_, index) => ({
      fileId: "file-" + index,
      mimeType: "image/jpeg",
      messageId: index + 1,
    }))

    await f.job.handle(
      session({
        data: {
          costCenterId: "cost-1",
          availabilityAccountId: "account-1",
          description: "Compra de toner",
          attachments,
        },
      })
    )

    expect(f.generate).not.toHaveBeenCalled()
    expect(f.messages.at(-1)).toBe(telegramFlowText("es").rejected)
  })

  it("fails an incomplete queued session before calling any dependency", async () => {
    const f = fixture()

    await expect(f.job.handle(session({ ready: false }))).rejects.toThrow(
      "Incomplete Telegram assistance job"
    )
    expect(f.downloadFile).not.toHaveBeenCalled()
    expect(f.generate).not.toHaveBeenCalled()
  })

  it("fails a purchase without a description before calling any dependency", async () => {
    const f = fixture()

    await expect(
      f.job.handle(
        session({
          data: {
            costCenterId: "cost-1",
            availabilityAccountId: "account-1",
            attachments: [
              { fileId: "file-1", mimeType: "image/jpeg", messageId: 5 },
            ],
          },
        })
      )
    ).rejects.toThrow("Incomplete Telegram assistance job")
    expect(f.generate).not.toHaveBeenCalled()
  })

  it("rethrows the processing error without notifying before the final attempt", async () => {
    const f = fixture()
    f.generate.mockRejectedValueOnce(new Error("Assistance down"))

    await expect(f.job.handle(session())).rejects.toThrow("Assistance down")
    expect(f.messages).toHaveLength(0)
  })

  it("notifies once on the final failed attempt", async () => {
    const f = fixture()
    f.generate.mockRejectedValueOnce(new Error("Assistance down"))
    f.isFinalAttempt.mockResolvedValueOnce(true)

    await expect(f.job.handle(session())).rejects.toThrow("Assistance down")
    expect(f.messages.at(-1)).toContain("No se pudo procesar la compra")
    expect(f.messages.at(-1)).toContain("Referencia: session-1")
  })

  it("does not notify a user whose permission was revoked during processing", async () => {
    const f = fixture()
    f.can.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    f.generate.mockRejectedValueOnce(new Error("Assistance down"))
    f.isFinalAttempt.mockResolvedValueOnce(true)

    await expect(f.job.handle(session())).rejects.toThrow("Assistance down")
    expect(f.can).toHaveBeenCalledTimes(1)
    expect(f.messages).toHaveLength(1)
  })

  it("rethrows the original error when the failure notification itself fails", async () => {
    const f = fixture({
      notify: jest.fn(async () => {
        throw new Error("Telegram down")
      }),
    })
    f.generate.mockRejectedValueOnce(new Error("Assistance down"))
    f.isFinalAttempt.mockResolvedValueOnce(true)

    await expect(f.job.handle(session())).rejects.toThrow("Assistance down")
  })

  it("uses BullMQ's unrecoverable error for a definitive Assistance failure", async () => {
    const f = fixture()
    f.generate.mockRejectedValueOnce(
      new GloriaAssistanceError({
        message: "model response truncated",
        erpRequestId: "erp-request-1",
        correlationId: "session-1",
        category: "assistance_error",
        retryable: false,
        httpStatus: 502,
        assistance: {
          requestId: "assistance-error-1",
          error: {
            code: "INVALID_MODEL_RESPONSE",
            message: "response truncated",
            field: null,
            imageIndex: null,
            retryable: false,
          },
        },
      })
    )

    await expect(f.job.handle(session())).rejects.toBeInstanceOf(
      UnrecoverableError
    )
    expect(f.generate).toHaveBeenCalledTimes(1)
    expect(f.messages.at(-1)).toContain("No fue posible interpretar")
    expect(f.messages.at(-1)).toContain("Referencia: session-1")
  })

  it("keeps a definitive failure unrecoverable when Redis cannot persist it", async () => {
    const f = fixture({ cacheWriteError: new Error("Redis unavailable") })
    f.generate.mockRejectedValueOnce(
      new GloriaAssistanceError({
        message: "invalid model response",
        erpRequestId: "erp-request-1",
        correlationId: "session-1",
        category: "assistance_error",
        retryable: false,
        httpStatus: 502,
        assistance: {
          requestId: "assistance-error-no-state",
          error: {
            code: "INVALID_MODEL_RESPONSE",
            message: "invalid model response",
            field: null,
            imageIndex: null,
            retryable: false,
          },
        },
      })
    )

    await expect(f.job.handle(session())).rejects.toMatchObject({
      name: "UnrecoverableError",
      assistanceCode: "INVALID_MODEL_RESPONSE",
      correlationId: "session-1",
    })
    expect(f.generate).toHaveBeenCalledTimes(1)
  })

  it("persists a terminal failure before a notification enqueue failure", async () => {
    const notify = jest.fn(async () => {
      throw new Error("notification queue unavailable")
    })
    const f = fixture({ notify })
    f.generate.mockRejectedValueOnce(
      new GloriaAssistanceError({
        message: "invalid model response",
        erpRequestId: "erp-request-1",
        correlationId: "session-1",
        category: "assistance_error",
        retryable: false,
        httpStatus: 502,
        assistance: {
          requestId: "assistance-error-terminal",
          error: {
            code: "INVALID_MODEL_RESPONSE",
            message: "invalid model response",
            field: null,
            imageIndex: null,
            retryable: false,
          },
        },
      })
    )

    await expect(f.job.handle(session())).rejects.toMatchObject({
      name: "UnrecoverableError",
    })
    const stored = JSON.parse((await f.cache.get(RESULT_KEY))!)
    expect(stored.retryable).toBe(false)
    expect(stored.notification.status).toBe("PENDING")

    f.generate.mockClear()
    await expect(f.job.handle(session())).rejects.toThrow(
      "notification queue unavailable"
    )
    expect(f.generate).not.toHaveBeenCalled()
  })

  it("turns the last retryable extraction failure into a terminal result", async () => {
    const f = fixture()
    f.isFinalAttempt.mockResolvedValueOnce(true)
    f.generate.mockRejectedValueOnce(
      new GloriaAssistanceError({
        message: "provider unavailable",
        erpRequestId: "erp-request-1",
        correlationId: "session-1",
        category: "assistance_error",
        retryable: true,
        httpStatus: 503,
        assistance: {
          requestId: "assistance-error-final",
          error: {
            code: "AI_PROVIDER_UNAVAILABLE",
            message: "temporarily unavailable",
            field: null,
            imageIndex: null,
            retryable: true,
          },
        },
      })
    )

    await expect(f.job.handle(session())).rejects.toMatchObject({
      assistanceCode: "AI_PROVIDER_UNAVAILABLE",
    })
    expect(JSON.parse((await f.cache.get(RESULT_KEY))!).kind).toBe("FAILURE")
    f.generate.mockClear()
    await f.job.handle(session())
    expect(f.generate).not.toHaveBeenCalled()
  })

  it("does not replace a stored success when Telegram delivery fails", async () => {
    const notify = jest.fn(async () => {
      throw new Error("Telegram unavailable")
    })
    const f = fixture({ cached: cachedSuccess, notify })

    await expect(f.job.handle(session())).rejects.toThrow(
      "Telegram unavailable"
    )
    expect(f.generate).not.toHaveBeenCalled()
    expect(JSON.parse((await f.cache.get(RESULT_KEY))!).kind).toBe("SUCCESS")
  })

  it("retries only the notification after a registered purchase", async () => {
    const notify = jest
      .fn<NonNullable<TelegramAssistanceDependencies["notify"]>>()
      .mockRejectedValueOnce(new Error("notification queue unavailable"))
      .mockResolvedValueOnce({ queued: false, confirmed: true })
    const f = fixture({ notify })
    f.generate.mockResolvedValueOnce({
      ...assistanceResult,
      financialConcept: {
        financialConceptId: "concept-1",
        status: "MATCHED",
      },
    })

    await expect(f.job.handle(session())).rejects.toThrow(
      "notification queue unavailable"
    )
    expect(f.generate).toHaveBeenCalledTimes(1)
    const stored = JSON.parse((await f.cache.get(RESULT_KEY))!)
    expect(stored.kind).toBe("SUCCESS")
    expect(stored.registration.status).toBe("REGISTERED")
    expect(stored.notification.status).toBe("PENDING")

    await f.job.handle(session())

    expect(f.generate).toHaveBeenCalledTimes(1)
    expect(f.purchaseRegistration.execute).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledTimes(2)
  })

  it("defers a retryable Assistance failure until BullMQ exhausts attempts", async () => {
    const f = fixture()
    f.generate.mockRejectedValueOnce(
      new GloriaAssistanceError({
        message: "provider unavailable",
        erpRequestId: "erp-request-1",
        correlationId: "session-1",
        category: "assistance_error",
        retryable: true,
        httpStatus: 503,
        assistance: {
          requestId: "assistance-error-2",
          error: {
            code: "AI_PROVIDER_UNAVAILABLE",
            message: "temporarily unavailable",
            field: null,
            imageIndex: null,
            retryable: true,
          },
        },
      })
    )

    await expect(f.job.handle(session())).rejects.toMatchObject({
      assistanceCode: "AI_PROVIDER_UNAVAILABLE",
      retryable: true,
    })
    expect(f.messages).toHaveLength(0)

    f.isFinalAttempt.mockResolvedValueOnce(true)
    f.generate.mockRejectedValueOnce(
      new GloriaAssistanceError({
        message: "provider timeout",
        erpRequestId: "erp-request-1",
        correlationId: "session-1",
        category: "assistance_error",
        retryable: true,
        httpStatus: 504,
        assistance: {
          requestId: "assistance-error-3",
          error: {
            code: "AI_PROVIDER_TIMEOUT",
            message: "timed out",
            field: null,
            imageIndex: null,
            retryable: true,
          },
        },
      })
    )
    await expect(f.job.handle(session())).rejects.toMatchObject({
      assistanceCode: "AI_PROVIDER_TIMEOUT",
    })
    expect(f.messages.at(-1)).toContain("Se agotó el tiempo de espera")
    expect(f.generate).toHaveBeenCalledTimes(2)
  })
  it("marks final technical INCOME registration failure unrecoverable while preserving state and allowing redispatch", async () => {
    const f = await prepareResolvedIncomeContinuation("BANK")
    f.isFinalAttempt.mockResolvedValueOnce(true)
    f.incomeRegistration.execute.mockRejectedValueOnce(
      new TelegramIncomeRegistrationError(
        "technical",
        true,
        "commit outcome unknown"
      )
    )

    await expect(f.job.handle(f.continuation)).rejects.toBeInstanceOf(
      UnrecoverableError
    )

    expect(f.messages.at(-1)).toBe(
      telegramFlowText("es").incomeFailure.technical
    )
    expect(f.generate).toHaveBeenCalledTimes(1)
    expect(f.incomeRegistration.execute).toHaveBeenCalledTimes(1)
    const preserved = JSON.parse((await f.cache.get(RESULT_KEY))!)
    expect(preserved).toMatchObject({
      kind: "SUCCESS",
      result: f.resolved.assistanceResponse,
      financialConcepts: f.state.financialConcepts,
      pendingOperation: {
        status: "RESOLVED",
        selectedFinancialConcept: { id: "concept-1", name: "Oferta" },
      },
    })
    expect(preserved.registration).toBeUndefined()
    expect(preserved.notification).toMatchObject({
      status: "DELIVERED",
      deliveryType: "MANUAL_CONCEPT_PROMPT",
    })

    await f.job.handle(f.continuation)

    expect(f.generate).toHaveBeenCalledTimes(1)
    expect(f.incomeRegistration.execute).toHaveBeenCalledTimes(2)
    const calls = f.incomeRegistration.execute.mock.calls.map(
      ([input]) => input
    )
    expect(calls[0]).toEqual(calls[1])
    expect(calls[0]).toMatchObject({
      sessionId: "session-1",
      selectedFinancialConceptId: "concept-1",
      response: f.resolved.assistanceResponse,
    })
    expect(f.messages.at(-1)).toContain("Ingreso registrado")
    const registered = JSON.parse((await f.cache.get(RESULT_KEY))!)
    expect(registered.registration.status).toBe("REGISTERED")
    expect(registered.pendingOperation).toBeUndefined()

    await f.job.handle(f.continuation)

    expect(f.generate).toHaveBeenCalledTimes(1)
    expect(f.incomeRegistration.execute).toHaveBeenCalledTimes(2)
  })

  it("recovers an expired RESOLVED INCOME selection from cached evidence and pending record", async () => {
    const f = await prepareResolvedIncomeContinuation("BANK")
    const expired = { ...f.resolved, expiresAt: Date.now() - 1 }
    await f.cache.set(
      RESULT_KEY,
      JSON.stringify({ ...f.state, pendingOperation: expired })
    )
    f.getPendingOperation.mockResolvedValue(expired)

    await f.job.handle(f.continuation)

    expect(f.generate).toHaveBeenCalledTimes(1)
    expect(f.incomeRegistration.execute).toHaveBeenCalledTimes(1)
    expect(f.incomeRegistration.execute).toHaveBeenCalledWith(
      expect.objectContaining({ selectedFinancialConceptId: "concept-1" })
    )
    expect(
      JSON.parse((await f.cache.get(RESULT_KEY))!).registration.status
    ).toBe("REGISTERED")
  })

  it("recovers a RESOLVED INCOME continuation from cached evidence when the pending record is gone", async () => {
    const f = await prepareResolvedIncomeContinuation("BANK")
    f.getPendingOperation.mockResolvedValue(undefined)

    await f.job.handle(f.continuation)

    expect(f.generate).toHaveBeenCalledTimes(1)
    expect(f.incomeRegistration.execute).toHaveBeenCalledTimes(1)
    expect(f.messages.at(-1)).toContain("Ingreso registrado")
  })

  it("accepts a reordered or reduced current INCOME catalog from a resolved continuation", async () => {
    const f = await prepareResolvedIncomeContinuation("BANK", "UNDEFINED", {
      concepts: [
        { id: "concept-1", label: "Oferta" },
        { id: "concept-2", label: "Diezmo" },
        { id: "concept-3", label: "Donación" },
      ],
    })
    const currentOptions = [f.resolved.options[2]!, f.resolved.options[0]!]

    await f.job.handle({
      ...f.continuation,
      options: currentOptions,
      data: { ...f.continuation.data, financialConceptId: "concept-1" },
    })

    expect(f.incomeRegistration.execute).toHaveBeenCalledTimes(1)
    expect(f.incomeRegistration.execute).toHaveBeenCalledWith(
      expect.objectContaining({ selectedFinancialConceptId: "concept-1" })
    )
  })

  it("rejects an invalid current INCOME catalog without registering", async () => {
    const cases = [
      {
        options: [
          { id: "concept-1", label: "Oferta" },
          { id: "foreign", label: "Ajeno" },
        ],
        selected: "concept-1",
      },
      {
        options: [
          { id: "concept-1", label: "Oferta" },
          { id: "concept-1", label: "Duplicado" },
        ],
        selected: "concept-1",
      },
      {
        options: [{ id: "concept-1", label: "Oferta" }],
        selected: "concept-2",
      },
    ]

    for (const current of cases) {
      const f = await prepareResolvedIncomeContinuation("BANK", "UNDEFINED", {
        concepts: [
          { id: "concept-1", label: "Oferta" },
          { id: "concept-2", label: "Diezmo" },
        ],
      })
      await expect(
        f.job.handle({
          ...f.continuation,
          options: current.options,
          data: {
            ...f.continuation.data,
            financialConceptId: current.selected,
          },
        })
      ).rejects.toThrow("Invalid or expired income selection")
      expect(f.incomeRegistration.execute).not.toHaveBeenCalled()
    }
  })

  it("rejects an expired PENDING INCOME selection without registering or overwriting cached state", async () => {
    const f = income("BANK", "UNDEFINED")
    await f.job.handle(f.data)
    const state = JSON.parse((await f.cache.get(RESULT_KEY))!)
    const expired = {
      ...state.pendingOperation,
      expiresAt: Date.now() - 1,
    }
    await f.cache.set(
      RESULT_KEY,
      JSON.stringify({ ...state, pendingOperation: expired })
    )
    f.getPendingOperation.mockResolvedValue(expired)
    const continuation: TelegramAssistanceJobData = {
      ...f.data,
      revision: expired.revision,
      requestId: expired.requestId,
      jobId: "telegram-income-registration-session-1",
      data: { ...f.data.data, financialConceptId: "concept-1" },
    }

    await expect(f.job.handle(continuation)).rejects.toThrow(
      "Invalid or expired income selection"
    )

    expect(f.generate).toHaveBeenCalledTimes(1)
    expect(f.incomeRegistration.execute).not.toHaveBeenCalled()
    const preserved = JSON.parse((await f.cache.get(RESULT_KEY))!)
    expect(preserved.kind).toBe("SUCCESS")
    expect(preserved.registration).toBeUndefined()
    expect(preserved.pendingOperation.status).toBe("PENDING")
  })

  it("rejects tampered INCOME evidence, arbitrary concepts and identity or modality mismatches", async () => {
    const arbitrary = await prepareResolvedIncomeContinuation("BANK")
    await expect(
      arbitrary.job.handle({
        ...arbitrary.continuation,
        data: {
          ...arbitrary.continuation.data,
          financialConceptId: "attacker-concept",
        },
      })
    ).rejects.toThrow()
    expect(arbitrary.incomeRegistration.execute).not.toHaveBeenCalled()

    const tampered = await prepareResolvedIncomeContinuation("BANK")
    const tamperedState = JSON.parse((await tampered.cache.get(RESULT_KEY))!)
    tamperedState.pendingOperation.selectedFinancialConcept = {
      id: "concept-999",
      name: "Fantasma",
    }
    await tampered.cache.set(RESULT_KEY, JSON.stringify(tamperedState))
    await expect(tampered.job.handle(tampered.continuation)).rejects.toThrow()
    expect(tampered.incomeRegistration.execute).not.toHaveBeenCalled()

    const identityMismatch = await prepareResolvedIncomeContinuation("BANK")
    const wrongIdentity = JSON.parse(
      (await identityMismatch.cache.get(RESULT_KEY))!
    )
    wrongIdentity.pendingOperation.memberId = "other-member"
    wrongIdentity.notification.memberId = "other-member"
    await identityMismatch.cache.set(RESULT_KEY, JSON.stringify(wrongIdentity))
    identityMismatch.getPendingOperation.mockResolvedValue(undefined)
    await expect(
      identityMismatch.job.handle(identityMismatch.continuation)
    ).rejects.toThrow()
    expect(identityMismatch.incomeRegistration.execute).not.toHaveBeenCalled()

    const wrongMode = await prepareResolvedIncomeContinuation("BANK")
    await expect(
      wrongMode.job.handle({
        ...wrongMode.continuation,
        data: {
          ...wrongMode.continuation.data,
          incomeMode: "CASH",
          attachments: [],
          receivedDate: "2026-01-12",
          receivedAmount: "200.00",
        },
      })
    ).rejects.toThrow()
    expect(wrongMode.incomeRegistration.execute).not.toHaveBeenCalled()
    expect(wrongMode.generate).toHaveBeenCalledTimes(1)
  })

  it("never reactivates a CANCELLED INCOME selection", async () => {
    const f = income("BANK", "UNDEFINED")
    await f.job.handle(f.data)
    const state = JSON.parse((await f.cache.get(RESULT_KEY))!)
    const cancelled = {
      ...state.pendingOperation,
      status: "CANCELLED",
      revision: state.pendingOperation.revision + 1,
    }
    f.getPendingOperation.mockResolvedValue(cancelled)
    const continuation: TelegramAssistanceJobData = {
      ...f.data,
      revision: cancelled.revision,
      requestId: cancelled.requestId,
      jobId: "telegram-income-registration-session-1",
      data: { ...f.data.data, financialConceptId: "concept-1" },
    }

    await expect(f.job.handle(continuation)).resolves.toBeUndefined()

    expect(f.generate).toHaveBeenCalledTimes(1)
    expect(f.incomeRegistration.execute).not.toHaveBeenCalled()
    expect(f.createPendingOperation).not.toHaveBeenCalled()
    expect(f.messages).toHaveLength(1)
    const preserved = JSON.parse((await f.cache.get(RESULT_KEY))!)
    expect(preserved.kind).toBe("SUCCESS")
    expect(preserved.registration).toBeUndefined()
    expect(preserved.pendingOperation.status).toBe("PENDING")
  })

  it.each([
    ["an invalid IANA zone", "America/SaoPaulo"],
    ["an empty zone", ""],
    ["a blank zone", "   "],
    ["a non-string zone", 42],
  ])(
    "rejects INCOME with %s before pending lookup, download or Assistance",
    async (_label, timezone) => {
      for (const mode of ["BANK", "CASH"] as const) {
        const f = income(mode, "MATCHED", {
          language: {
            resolve: async () => ({
              lang: "es",
              country: "BR",
              timezone: timezone as string,
            }),
          },
        })

        await expect(f.job.handle(f.data)).resolves.toBeUndefined()

        expect(f.messages.at(-1)).toBe(
          telegramFlowText("es").incomeTimezoneInvalid
        )
        expect(f.generate).not.toHaveBeenCalled()
        expect(f.downloadFile).not.toHaveBeenCalled()
        expect(f.getPendingOperation).not.toHaveBeenCalled()
        expect(f.incomeRegistration.execute).not.toHaveBeenCalled()
        expect(f.isFinalAttempt).not.toHaveBeenCalled()
      }
    }
  )

  it("rejects ineligible BANK INCOME accounts before downloading or calling Assistance", async () => {
    const accountFor = (source: unknown) => ({
      getChurchId: () => "church-1",
      getAvailabilityAccountId: () => "account-1",
      getAccountName: () => "Banco",
      getSymbol: () => "R$",
      getType: () => AccountType.BANK,
      getSource: () => source,
      toPrimitives: () => ({ active: true }),
    })
    for (const source of [
      undefined,
      {},
      { bankId: "" },
      { bankId: "   " },
      { bankId: 42 },
      { bankId: { id: "bank-1" } },
    ]) {
      const tools = new FinancialTools(
        {} as never,
        { many: jest.fn(async () => [accountFor(source)]) } as never,
        { search: jest.fn(async () => []) } as never,
        { all: jest.fn(async () => []) } as never
      )
      const f = income("BANK", "MATCHED", { catalogs: tools })

      await f.job.handle(f.data)

      expect(f.downloadFile).not.toHaveBeenCalled()
      expect(f.generate).not.toHaveBeenCalled()
      expect(f.incomeRegistration.execute).not.toHaveBeenCalled()
      expect(f.messages.at(-1)).toBe(
        telegramFlowText("es").incomeFailure.catalog
      )
    }

    const tools = new FinancialTools(
      {} as never,
      {
        many: jest.fn(async () => [accountFor({ bankId: "bank-1" })]),
      } as never,
      {
        search: jest.fn(async () => [
          {
            getFinancialConceptId: () => "concept-1",
            getName: () => "Oferta",
            getDescription: () => undefined,
          },
        ]),
      } as never,
      {
        all: jest.fn(async () => [
          {
            getBankId: () => "bank-1",
            getChurchId: () => "church-1",
            isActive: () => true,
            isConnectedProvider: () => false,
          },
        ]),
      } as never
    )
    const valid = income("BANK", "MATCHED", { catalogs: tools })

    await valid.job.handle(valid.data)

    expect(valid.downloadFile).toHaveBeenCalledTimes(1)
    expect(valid.generate).toHaveBeenCalledTimes(1)
    expect(valid.incomeRegistration.execute).toHaveBeenCalledTimes(1)
  })
})
