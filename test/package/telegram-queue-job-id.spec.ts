import { describe, expect, it, jest } from "bun:test"
import { Job } from "bullmq"
import type { MinimalQueue } from "bullmq"
import { buildTelegramAssistanceJobId } from "@/package/chatbot/services/TelegramFlow.factory"
import {
  buildTelegramAssistanceNotificationJobId,
  dispatchTelegramNotification,
} from "@/package/chatbot/services/TelegramNotificationDispatcher"
import { QueueRegistry } from "@/package/queue/infrastructure/QueueRegistry"

class BullMqJobValidationProbe extends Job {
  validateJobOptions(): void {
    this.validateOptions(this.asJSON())
  }
}

const queue = {
  name: "telegram-test",
  qualifiedName: "bull:telegram-test",
  opts: {},
  toKey: (type: string) => `bull:telegram-test:${type}`,
  backend: undefined,
} as unknown as MinimalQueue

function expectBullMqJobIdToBeValid(jobId: string): void {
  const job = new BullMqJobValidationProbe(
    queue,
    "TelegramTestJob",
    {},
    {
      jobId,
    }
  )
  job.validateJobOptions()
}

describe("Telegram BullMQ job IDs", () => {
  it("uses IDs accepted by the installed BullMQ version", () => {
    expectBullMqJobIdToBeValid(
      buildTelegramAssistanceJobId("550e8400-e29b-41d4-a716-446655440000")
    )
    expectBullMqJobIdToBeValid(
      buildTelegramAssistanceNotificationJobId(
        "550e8400-e29b-41d4-a716-446655440000",
        "delivery-1"
      )
    )
  })

  it("documents why the old colon-delimited IDs are invalid", () => {
    expect(() =>
      expectBullMqJobIdToBeValid("telegram-assistance:session-1")
    ).toThrow("Custom Id cannot contain :")
  })

  it("does not treat a completed job for another delivery generation as confirmation", async () => {
    const remove = jest.fn(async () => undefined)
    const add = jest.fn(async () => undefined)
    const queue = {
      getJob: jest.fn(async () => ({
        data: {
          stateKey: "state-key",
          deliveryId: "old-delivery",
        },
        getState: jest.fn(async () => "completed"),
        remove,
      })),
      add,
    }
    const getQueue = jest
      .spyOn(QueueRegistry.getInstance(), "getQueue")
      .mockReturnValue(queue as never)
    try {
      const result = await dispatchTelegramNotification({
        chatId: "100",
        message: "Nuevo resultado",
        stateKey: "state-key",
        sessionId: "session-1",
        correlationId: "correlation-1",
        deliveryId: "new-delivery",
        lang: "es",
        deliveryType: "MESSAGE",
        churchId: "church-1",
        userId: "user-1",
        telegramUserId: "100",
        action: "PURCHASE",
      })

      expect(result).toEqual({ queued: true, confirmed: false })
      expect(remove).toHaveBeenCalledTimes(1)
      expect(add).toHaveBeenCalledTimes(1)
    } finally {
      getQueue.mockRestore()
    }
  })

  it("uses a separate job identity for each delivery generation", () => {
    const sessionId = "session-1"
    expect(
      buildTelegramAssistanceNotificationJobId(sessionId, "prompt")
    ).not.toBe(
      buildTelegramAssistanceNotificationJobId(sessionId, "registered")
    )
  })
})
