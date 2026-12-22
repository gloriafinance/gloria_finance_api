import { describe, expect, it, jest } from "bun:test"
import { TelegramNotificationJob } from "@/package/chatbot"
import { TelegramAssistanceNotificationJob } from "@/package/chatbot/jobs/TelegramAssistanceNotification.job"
import {
  telegramExpenseRegistered,
  telegramExpenseRegistrationFailureMessage,
  telegramManualConceptSelectionMessage,
  telegramPurchaseRegistered,
  telegramPurchaseRegistrationFailureMessage,
} from "@/package/chatbot/localization/TelegramFlow.localization"
import type { GloriaAssistanceExpenseResponse } from "@/package/chatbot/services/GloriaAssistance.client"

function createCache(initial: unknown) {
  let value = JSON.stringify(initial)
  return {
    get: jest.fn(async () => value),
    set: jest.fn(async (_key: string, next: string) => {
      value = next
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
        if (value !== expectedRaw) return 0
        value = nextRaw
        return 1
      }
    ),
    read: () => JSON.parse(value),
  }
}

const payload = {
  chatId: "100",
  message: "Resultado",
  stateKey: "telegram:assistance:state:v4:church:user:session",
  sessionId: "session-1",
  correlationId: "session-1",
  deliveryId: "delivery-1",
  lang: "es",
  deliveryType: "MESSAGE" as const,
}

const state = {
  version: 4,
  kind: "SUCCESS",
  result: {},
  financialConcepts: [],
  notification: {
    ...{
      status: "PENDING",
      updatedAt: 0,
      churchId: "church-1",
      userId: "user-1",
      chatId: "100",
      telegramUserId: "100",
      action: "PURCHASE",
      sessionId: "session-1",
      correlationId: "correlation-1",
      deliveryId: "delivery-1",
      lang: "es",
      deliveryType: "MESSAGE",
      message: "Resultado",
    },
  },
}

const deferredState = {
  version: 4,
  kind: "SUCCESS",
  result: {},
  financialConcepts: [],
  notification: {
    status: "PENDING",
    updatedAt: 0,
    churchId: "church-1",
    userId: "user-1",
    chatId: "100",
    telegramUserId: "100",
    action: "PURCHASE",
    sessionId: "session-1",
    correlationId: "correlation-1",
    deliveryId: "delivery-1",
    lang: "es",
    deliveryType: "MESSAGE",
    message: "Resultado diferido",
  },
}

const failureState = {
  version: 4,
  kind: "FAILURE",
  failureCategory: "document",
  retryable: false,
  requestId: "erp-request-1",
  correlationId: "correlation-1",
  assistanceRequestId: "assistance-error-1",
  errorCode: "INVALID_MODEL_RESPONSE",
  notification: {
    ...deferredState.notification,
    message: "No fue posible interpretar el comprobante",
  },
}

const buildManualPendingOperation = () => ({
  sessionId: "session-1",
  requestId: "assistance-1",
  operationType: "PURCHASE" as const,
  churchId: "church-1",
  userId: "user-1",
  chatId: "100",
  telegramUserId: "100",
  costCenterId: "cost-1",
  availabilityAccountId: "account-1",
  description: "Compra",
  attachments: [],
  assistanceResponse: {
    requestId: "assistance-1",
    operationType: "PURCHASE" as const,
    status: "VALID" as const,
    purchase: {
      purchaseDate: null,
      currency: "BRL",
      total: "1",
      tax: "0",
      items: [{ name: "Item", quantity: "1", price: "1", total: "1" }],
    },
    issues: [],
    financialConcept: {
      financialConceptId: null,
      status: "UNDEFINED" as const,
    },
  },
  options: [{ id: "concept-1", label: "Concepto" }],
  status: "PENDING" as const,
  revision: 0,
  page: 0,
  createdAt: Date.now(),
  expiresAt: Date.now() + 60_000,
})

const expenseResponse = (
  overrides: Partial<GloriaAssistanceExpenseResponse> = {}
): GloriaAssistanceExpenseResponse => ({
  requestId: "assistance-expense-1",
  operationType: "EXPENSE",
  status: "VALID",
  expense: { date: "2026-10-21", currency: "VES", amount: "1500.00" },
  issues: [],
  financialConcept: { financialConceptId: null, status: "UNDEFINED" },
  ...overrides,
})

const buildExpenseManualPendingOperation = () => ({
  sessionId: "session-1",
  requestId: "assistance-expense-1",
  operationType: "EXPENSE" as const,
  churchId: "church-1",
  userId: "user-1",
  chatId: "100",
  telegramUserId: "100",
  costCenterId: "cost-1",
  availabilityAccountId: "account-1",
  description: "Combustible",
  attachments: [],
  assistanceResponse: expenseResponse(),
  options: [{ id: "concept-expense", label: "Combustible" }],
  status: "PENDING" as const,
  revision: 0,
  page: 0,
  createdAt: Date.now(),
  expiresAt: Date.now() + 60_000,
})

const expenseManualState = {
  ...deferredState,
  result: expenseResponse(),
  financialConcepts: [
    { financialConceptId: "concept-expense", name: "Combustible" },
  ],
  pendingOperation: buildExpenseManualPendingOperation(),
  notification: {
    ...deferredState.notification,
    action: "EXPENSE",
    deliveryType: "MANUAL_CONCEPT_PROMPT" as const,
    deliveryId: "prompt",
    message: "Prompt gasto",
  },
}

describe("TelegramAssistanceNotificationJob", () => {
  it("marks delivery only after Telegram confirms success", async () => {
    const cache = createCache(state)
    const job = new TelegramAssistanceNotificationJob(cache, {
      can: jest.fn(async () => true),
    })
    const send = jest
      .spyOn(job, "sendTelegramMessage")
      .mockResolvedValueOnce(undefined)

    await job.handle(payload)

    expect(send).toHaveBeenCalledWith("100", "Resultado")
    expect(cache.read().notification.status).toBe("DELIVERED")
  })

  it("keeps the notification non-delivered after a Telegram failure", async () => {
    const cache = createCache(state)
    const job = new TelegramAssistanceNotificationJob(cache, {
      can: jest.fn(async () => true),
    })
    jest
      .spyOn(job, "sendTelegramMessage")
      .mockRejectedValueOnce(new Error("Telegram unavailable"))

    await expect(job.handle(payload)).rejects.toThrow("Telegram unavailable")
    expect(cache.read().notification.status).toBe("PENDING")
  })

  it("revalidates permission before delivering a deferred notification", async () => {
    const cache = createCache(deferredState)
    const can = jest.fn(async () => false)
    const job = new TelegramAssistanceNotificationJob(cache, { can })
    const send = jest.spyOn(job, "sendTelegramMessage")

    await job.handle({ ...payload, stateKey: payload.stateKey })

    expect(can).toHaveBeenCalledWith(
      expect.objectContaining({
        churchId: "church-1",
        userId: "user-1",
        chatId: "100",
      }),
      "PURCHASE"
    )
    expect(send).not.toHaveBeenCalled()
    expect(cache.read().notification.status).toBe("SUPPRESSED")
  })

  it("delivers a persisted definitive failure through the notification worker", async () => {
    const cache = createCache(failureState)
    const job = new TelegramAssistanceNotificationJob(cache, {
      can: jest.fn(async () => true),
    })
    const send = jest
      .spyOn(job, "sendTelegramMessage")
      .mockResolvedValueOnce(undefined)

    await job.handle({ ...payload, message: failureState.notification.message })

    expect(send).toHaveBeenCalledWith(
      "100",
      "No fue posible interpretar el comprobante"
    )
    expect(cache.read().notification.status).toBe("DELIVERED")
  })

  it("reconstructs the manual concept keyboard after prompt delivery retries", async () => {
    const pendingOperation = buildManualPendingOperation()
    const manualState = {
      ...deferredState,
      pendingOperation,
      notification: {
        ...deferredState.notification,
        deliveryType: "MANUAL_CONCEPT_PROMPT",
      },
    }
    const cache = createCache(manualState)
    const sendOptions = jest.fn(async () => undefined)
    const pendingOperations = {
      get: jest.fn(async () => undefined),
      create: jest.fn(async () => true),
      run: jest.fn(),
    }
    const job = new TelegramAssistanceNotificationJob(
      cache,
      { can: jest.fn(async () => true) },
      pendingOperations as never
    )
    jest.spyOn(job, "sendOptions").mockImplementation(sendOptions)

    await job.handle(payload)

    expect(pendingOperations.create).toHaveBeenCalledWith(pendingOperation)
    expect(sendOptions).toHaveBeenCalledWith(
      "100",
      expect.stringContaining("Selecciona"),
      expect.arrayContaining([
        expect.arrayContaining([
          expect.objectContaining({
            callback_data: expect.stringContaining("c:session-1"),
          }),
        ]),
      ])
    )
    expect(cache.read().notification.status).toBe("DELIVERED")
  })

  it("reconstructs an EXPENSE manual concept keyboard without purchase wording", async () => {
    const cache = createCache(expenseManualState)
    const sendOptions = jest.fn(async () => undefined)
    const pendingOperations = {
      get: jest.fn(async () => undefined),
      create: jest.fn(async () => true),
      run: jest.fn(),
    }
    const job = new TelegramAssistanceNotificationJob(
      cache,
      { can: jest.fn(async () => true) },
      pendingOperations as never
    )
    jest.spyOn(job, "sendOptions").mockImplementation(sendOptions)

    await job.handle({
      ...payload,
      action: "EXPENSE",
      deliveryId: "prompt",
      deliveryType: "MANUAL_CONCEPT_PROMPT",
    })

    expect(pendingOperations.create).toHaveBeenCalledWith(
      expenseManualState.pendingOperation
    )
    expect(sendOptions).toHaveBeenCalledWith(
      "100",
      expect.stringContaining("Comprobante de gasto procesado"),
      expect.any(Array)
    )
    const message = sendOptions.mock.calls[0]?.[1] as string
    expect(message).toContain("Fecha: 21/10/2026")
    expect(message).toContain("Importe documental: 1500.00 VES")
    expect(message).toContain(
      "Selecciona el concepto financiero correspondiente."
    )
    expect(message.toLowerCase()).not.toContain("compra")
    expect(message.toLowerCase()).not.toContain("producto")
    expect(cache.read().notification.status).toBe("DELIVERED")
  })

  it("suppresses a deferred EXPENSE notification when permission was revoked", async () => {
    const cache = createCache({
      ...deferredState,
      notification: {
        ...deferredState.notification,
        action: "EXPENSE",
        message: "Gasto registrado correctamente",
      },
    })
    const can = jest.fn(async () => false)
    const job = new TelegramAssistanceNotificationJob(cache, { can })
    const send = jest.spyOn(job, "sendTelegramMessage")

    await job.handle(payload)

    expect(can).toHaveBeenCalledWith(expect.anything(), "EXPENSE")
    expect(send).not.toHaveBeenCalled()
    expect(cache.read().notification.status).toBe("SUPPRESSED")
  })

  it("rejects a notification payload whose operation identity does not match its state", async () => {
    const cache = createCache({
      ...deferredState,
      notification: { ...deferredState.notification, action: "EXPENSE" },
    })
    const job = new TelegramAssistanceNotificationJob(cache, {
      can: jest.fn(async () => true),
    })
    const send = jest.spyOn(job, "sendTelegramMessage")

    await expect(
      job.handle({ ...payload, action: "PURCHASE" })
    ).rejects.toThrow("notification identity is invalid")
    expect(send).not.toHaveBeenCalled()
  })

  it("does not let an EXPENSE manual prompt mark the final confirmation delivered", async () => {
    const cache = createCache(expenseManualState)
    const pendingOperations = {
      get: jest.fn(async () => undefined),
      create: jest.fn(async () => true),
      run: jest.fn(),
    }
    const job = new TelegramAssistanceNotificationJob(
      cache,
      { can: jest.fn(async () => true) },
      pendingOperations as never
    )
    jest.spyOn(job, "sendOptions").mockImplementation(async () => {
      const current = cache.read()
      const { pendingOperation: _pendingOperation, ...withoutPending } = current
      await cache.set(
        payload.stateKey,
        JSON.stringify({
          ...withoutPending,
          registration: { status: "REGISTERED", updatedAt: 1 },
          notification: {
            ...current.notification,
            status: "PENDING",
            deliveryType: "MESSAGE",
            deliveryId: "registered",
            message: "Gasto registrado correctamente",
          },
        })
      )
    })

    await job.handle({
      ...payload,
      action: "EXPENSE",
      deliveryId: "prompt",
      deliveryType: "MANUAL_CONCEPT_PROMPT",
    })

    const persisted = cache.read()
    expect(persisted.registration.status).toBe("REGISTERED")
    expect(persisted.notification).toEqual(
      expect.objectContaining({
        deliveryId: "registered",
        status: "PENDING",
      })
    )
  })

  it("does not let an old manual prompt mark the final confirmation delivered", async () => {
    const pendingOperation = buildManualPendingOperation()
    const manualState = {
      ...deferredState,
      pendingOperation,
      notification: {
        ...deferredState.notification,
        deliveryType: "MANUAL_CONCEPT_PROMPT" as const,
        deliveryId: "prompt",
      },
    }
    const cache = createCache(manualState)
    const pendingOperations = {
      get: jest.fn(async () => undefined),
      create: jest.fn(async () => true),
      run: jest.fn(),
    }
    const job = new TelegramAssistanceNotificationJob(
      cache,
      {
        can: jest.fn(async () => true),
      },
      pendingOperations
    )
    jest.spyOn(job, "sendOptions").mockImplementation(async () => {
      const current = cache.read()
      const { pendingOperation: _pendingOperation, ...withoutPending } = current
      await cache.set(
        payload.stateKey,
        JSON.stringify({
          ...withoutPending,
          notification: {
            ...current.notification,
            status: "PENDING",
            deliveryType: "MESSAGE",
            deliveryId: "registered",
            message: "Compra registrada",
          },
        })
      )
    })

    await job.handle({
      ...payload,
      deliveryId: "prompt",
      deliveryType: "MANUAL_CONCEPT_PROMPT",
    })

    expect(cache.read().notification).toEqual(
      expect.objectContaining({
        deliveryId: "registered",
        status: "PENDING",
      })
    )

    const send = jest
      .spyOn(job, "sendTelegramMessage")
      .mockResolvedValueOnce(undefined)
    await job.handle({
      ...payload,
      deliveryId: "registered",
      message: "Compra registrada",
      deliveryType: "MESSAGE",
    })

    expect(send).toHaveBeenCalledWith("100", "Compra registrada")
    expect(cache.read().notification.status).toBe("DELIVERED")
  })
})

describe("Telegram EXPENSE notification localization", () => {
  it("formats expense manual prompts without purchase references in all languages", () => {
    for (const [lang, purchaseWord] of [
      ["es", ["compra", "producto"]],
      ["pt-BR", ["compra", "produto"]],
      ["en", ["purchase", "product"]],
    ] as const) {
      const message = telegramManualConceptSelectionMessage(
        lang,
        expenseResponse()
      )
      expect(message).toContain("21/10/2026")
      expect(message).toContain("1500.00 VES")
      const normalized = message.toLowerCase()
      for (const word of purchaseWord) {
        expect(normalized).not.toContain(word)
      }
    }
  })

  it("uses the confirmed availability account symbol for expense success in all languages", () => {
    const messages = {
      es: telegramExpenseRegistered("es", {
        expenseDate: "2026-10-21",
        amount: "1500.00",
        currencySymbol: "Bs",
        financialConceptName: "Combustible",
        costCenterName: "Administración",
        availabilityAccountName: "Banco de Venezuela",
      }),
      "pt-BR": telegramExpenseRegistered("pt-BR", {
        expenseDate: "2026-10-21",
        amount: "1500.00",
        currencySymbol: "Bs",
        financialConceptName: "Combustível",
        costCenterName: "Administração",
        availabilityAccountName: "Banco da Venezuela",
      }),
      en: telegramExpenseRegistered("en", {
        expenseDate: "2026-10-21",
        amount: "1500.00",
        currencySymbol: "Bs",
        financialConceptName: "Fuel",
        costCenterName: "Administration",
        availabilityAccountName: "Bank of Venezuela",
      }),
    }
    expect(messages.es).toContain("✅ Gasto registrado correctamente")
    expect(messages.es).toContain("Fecha: 21/10/2026")
    expect(messages.es).toContain("Importe: Bs 1500.00")
    expect(messages.es).toContain("Concepto: Combustible")
    expect(messages.es).toContain("Cuenta: Banco de Venezuela")
    expect(messages["pt-BR"]).toContain("✅ Gasto registrado com sucesso")
    expect(messages["pt-BR"]).toContain("Data: 21/10/2026")
    expect(messages["pt-BR"]).toContain("Valor: Bs 1500.00")
    expect(messages.en).toContain("✅ Expense recorded successfully")
    expect(messages.en).toContain("Date: 21/10/2026")
    expect(messages.en).toContain("Amount: Bs 1500.00")
    for (const message of Object.values(messages)) {
      const normalized = message.toLowerCase()
      expect(normalized).not.toContain("compra")
      expect(normalized).not.toContain("purchase")
    }
  })

  it("provides expense-specific registration failure categories in all languages", () => {
    for (const lang of ["es", "pt-BR", "en"] as const) {
      for (const category of [
        "document",
        "authorization",
        "catalog",
        "period",
        "conflict",
        "technical",
      ] as const) {
        const message = telegramExpenseRegistrationFailureMessage(
          lang,
          category
        )
        expect(message.length).toBeGreaterThan(0)
        const normalized = message.toLowerCase()
        expect(normalized).not.toContain("compra")
        expect(normalized).not.toContain("purchase")
      }
    }
  })

  it("preserves PURCHASE messages as a regression guard", () => {
    expect(
      telegramPurchaseRegistered("es", {
        purchaseDate: "2026-10-21",
        total: "10.00",
        currencySymbol: "R$",
        financialConceptName: "Compra operativa",
        costCenterName: "Administración",
        availabilityAccountName: "Caja",
      })
    ).toContain("✅ Compra registrada correctamente")
    expect(
      telegramPurchaseRegistrationFailureMessage("es", "document")
    ).toContain("No se pudo registrar la compra")
  })
})

describe("TelegramNotificationJob", () => {
  it("keeps operational notifications on TELEGRAM_CHAT_ID", async () => {
    const previousChatId = process.env.TELEGRAM_CHAT_ID
    process.env.TELEGRAM_CHAT_ID = "999"
    try {
      const job = new TelegramNotificationJob()
      const send = jest
        .spyOn(job, "sendTelegramMessage")
        .mockResolvedValueOnce(undefined)

      await job.handle({ message: "Operational notification" })

      expect(send).toHaveBeenCalledWith("999", "Operational notification")
    } finally {
      if (previousChatId === undefined) delete process.env.TELEGRAM_CHAT_ID
      else process.env.TELEGRAM_CHAT_ID = previousChatId
    }
  })
})
