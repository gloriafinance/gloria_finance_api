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
  stateKey: "telegram:assistance:state:v3:church:user:session",
  sessionId: "session-1",
  correlationId: "session-1",
}

const state = {
  version: 3,
  kind: "SUCCESS",
  result: {},
  notification: { status: "PENDING", updatedAt: 0 },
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
    message: "Resultado diferido",
  },
}

describe("TelegramAssistanceNotificationJob", () => {
  it("marks delivery only after Telegram confirms success", async () => {
    const cache = createCache(state)
    const job = new TelegramAssistanceNotificationJob(cache)
    const send = jest
      .spyOn(job, "sendTelegramMessage")
      .mockResolvedValueOnce(undefined)

    await job.handle(payload)

    expect(send).toHaveBeenCalledWith("100", "Resultado")
    expect(cache.read().notification.status).toBe("DELIVERED")
  })

  it("keeps the notification non-delivered after a Telegram failure", async () => {
    const cache = createCache(state)
    const job = new TelegramAssistanceNotificationJob(cache)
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
