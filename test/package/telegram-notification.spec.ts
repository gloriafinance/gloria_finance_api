import { describe, expect, it, jest } from "bun:test"
import { TelegramNotificationJob } from "@/package/chatbot"
import { TelegramAssistanceNotificationJob } from "@/package/chatbot/jobs/TelegramAssistanceNotification.job"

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
        expectedDeliveryId: string,
        status: string,
        updatedAt: string
      ) => {
        const parsed = JSON.parse(value)
        if (parsed.notification.deliveryId !== expectedDeliveryId) return 0
        parsed.notification.status = status
        parsed.notification.updatedAt = Number(updatedAt)
        value = JSON.stringify(parsed)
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
