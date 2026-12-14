import { QueueRegistry } from "@/package/queue/infrastructure/QueueRegistry"
import {
  TelegramNotificationJob,
  type TelegramNotificationPayload,
} from "../index"

export type TelegramNotificationDispatchResult = {
  queued: boolean
  confirmed: boolean
}

export async function dispatchTelegramNotification(
  payload: TelegramNotificationPayload
): Promise<TelegramNotificationDispatchResult> {
  const queue = QueueRegistry.getInstance().getQueue(
    TelegramNotificationJob.name
  )
  if (!queue) throw new Error("Telegram notification queue unavailable")

  await queue.add(TelegramNotificationJob.name, payload, {
    jobId: `telegram-notification:${payload.sessionId}`,
    attempts: 3,
    backoff: { type: "exponential", delay: 5000 },
    removeOnComplete: { age: 172800 },
    removeOnFail: { age: 604800 },
  })
  return { queued: true, confirmed: false }
}
