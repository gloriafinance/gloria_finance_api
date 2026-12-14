import { describe, expect, it } from "bun:test"
import { Job } from "bullmq"
import type { MinimalQueue } from "bullmq"
import { buildTelegramAssistanceJobId } from "@/package/chatbot/services/TelegramFlow.factory"
import { buildTelegramAssistanceNotificationJobId } from "@/package/chatbot/services/TelegramNotificationDispatcher"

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
        "550e8400-e29b-41d4-a716-446655440000"
      )
    )
  })

  it("documents why the old colon-delimited IDs are invalid", () => {
    expect(() =>
      expectBullMqJobIdToBeValid("telegram-assistance:session-1")
    ).toThrow("Custom Id cannot contain :")
  })
})
