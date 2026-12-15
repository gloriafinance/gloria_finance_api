import { describe, expect, it, jest } from "bun:test"
import { TelegramNotificationJob } from "@/package/chatbot"
import { TelegramAssistanceNotificationJob } from "@/package/chatbot/jobs/TelegramAssistanceNotification.job"
import { QueueRegistry } from "@/package/queue/infrastructure/QueueRegistry"

function createCache(initial: unknown) {
  let value = JSON.stringify(initial)
  return {
    get: jest.fn(async () => value),
    set: jest.fn(async (_key: string, next: string) => {
      value = next
      return "OK"
    }),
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
  generationStatus: "COMPLETED",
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
  generationStatus: "COMPLETED",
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
    expect(cache.read().notification.status).toBe("DELIVERING")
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

  it("re-enqueues pending state after the notification worker is restarted", async () => {
    const baseCache = createCache(deferredState)
    const scan = jest.fn(async () => ["0", [payload.stateKey]] as const)
    const cache = { ...baseCache, scan }
    const queue = {
      getJob: jest.fn(async () => undefined),
      add: jest.fn(async () => undefined),
    }
    const getQueue = jest
      .spyOn(QueueRegistry.getInstance(), "getQueue")
      .mockReturnValue(queue as never)
    try {
      const job = new TelegramAssistanceNotificationJob(cache, {
        can: jest.fn(async () => true),
      })

      await job.handle({})

      expect(queue.add).toHaveBeenCalledWith(
        "TelegramAssistanceNotificationJob",
        expect.objectContaining({
          stateKey: payload.stateKey,
          sessionId: "session-1",
          correlationId: "correlation-1",
        }),
        expect.objectContaining({
          jobId: "telegram-notification-session-1",
          attempts: 3,
        })
      )
    } finally {
      getQueue.mockRestore()
    }
  })

  it("does not recover a retryable generation failure while extraction can still retry", async () => {
    const retryableState = {
      ...deferredState,
      kind: "FAILURE",
      generationStatus: "RETRYABLE",
      failureCategory: "unavailable",
      retryable: true,
      requestId: "erp-request-1",
      errorCode: "AI_PROVIDER_UNAVAILABLE",
    }
    const baseCache = createCache(retryableState)
    const scan = jest.fn(async () => ["0", [payload.stateKey]] as const)
    const queue = {
      getJob: jest.fn(async () => undefined),
      add: jest.fn(async () => undefined),
    }
    const getQueue = jest
      .spyOn(QueueRegistry.getInstance(), "getQueue")
      .mockReturnValue(queue as never)
    try {
      await new TelegramAssistanceNotificationJob(
        { ...baseCache, scan },
        { can: jest.fn(async () => true) }
      ).handle({})

      expect(queue.add).not.toHaveBeenCalled()
    } finally {
      getQueue.mockRestore()
    }
  })

  it("does not deliver a direct job for a retryable generation failure", async () => {
    const retryableState = {
      version: 4,
      kind: "FAILURE",
      generationStatus: "RETRYABLE",
      failureCategory: "unavailable",
      retryable: true,
      requestId: "erp-request-1",
      correlationId: "correlation-1",
      errorCode: "AI_PROVIDER_UNAVAILABLE",
      notification: deferredState.notification,
    }
    const cache = createCache(retryableState)
    const job = new TelegramAssistanceNotificationJob(cache, {
      can: jest.fn(async () => true),
    })
    const send = jest.spyOn(job, "sendTelegramMessage")

    await job.handle(payload)

    expect(send).not.toHaveBeenCalled()
    expect(cache.read().notification.status).toBe("PENDING")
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

  it("re-enqueues a manual prompt after its notification attempts are exhausted", async () => {
    const staleManualState = {
      ...deferredState,
      pendingOperation: buildManualPendingOperation(),
      notification: {
        ...deferredState.notification,
        status: "DELIVERING",
        updatedAt: Date.now() - 61_000,
        deliveryType: "MANUAL_CONCEPT_PROMPT",
      },
    }
    const baseCache = createCache(staleManualState)
    const scan = jest.fn(async () => ["0", [payload.stateKey]] as const)
    const queue = {
      getJob: jest.fn(async () => undefined),
      add: jest.fn(async () => undefined),
    }
    const getQueue = jest
      .spyOn(QueueRegistry.getInstance(), "getQueue")
      .mockReturnValue(queue as never)
    try {
      await new TelegramAssistanceNotificationJob(
        { ...baseCache, scan },
        { can: jest.fn(async () => true) }
      ).handle({})

      expect(queue.add).toHaveBeenCalledWith(
        "TelegramAssistanceNotificationJob",
        expect.objectContaining({
          deliveryType: "MANUAL_CONCEPT_PROMPT",
          stateKey: payload.stateKey,
        }),
        expect.objectContaining({ attempts: 3 })
      )
    } finally {
      getQueue.mockRestore()
    }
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
