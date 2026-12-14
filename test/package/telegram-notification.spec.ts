import { describe, expect, it, jest } from "bun:test"
import { TelegramNotificationJob } from "@/package/chatbot"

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

describe("TelegramNotificationJob", () => {
  it("marks delivery only after Telegram confirms success", async () => {
    const cache = createCache(state)
    const job = new TelegramNotificationJob(cache)
    const send = jest
      .spyOn(job, "sendTelegramMessage")
      .mockResolvedValueOnce(undefined)

    await job.handle(payload)

    expect(send).toHaveBeenCalledWith("100", "Resultado")
    expect(cache.read().notification.status).toBe("DELIVERED")
  })

  it("keeps the notification non-delivered after a Telegram failure", async () => {
    const cache = createCache(state)
    const job = new TelegramNotificationJob(cache)
    jest
      .spyOn(job, "sendTelegramMessage")
      .mockRejectedValueOnce(new Error("Telegram unavailable"))

    await expect(job.handle(payload)).rejects.toThrow("Telegram unavailable")
    expect(cache.read().notification.status).toBe("DELIVERING")
  })
})
