import { QueueRegistry } from "@/package/queue/infrastructure/QueueRegistry"
import {
  TELEGRAM_ASSISTANCE_NOTIFICATION_JOB,
  type TelegramAssistanceNotificationPayload,
} from "../jobs/TelegramAssistanceNotification.job"

export type TelegramNotificationDispatchResult = {
  queued: boolean
  confirmed: boolean
}

export async function dispatchTelegramNotification(
  payload: TelegramAssistanceNotificationPayload
): Promise<TelegramNotificationDispatchResult> {
  const queue = QueueRegistry.getInstance().getQueue(
    TELEGRAM_ASSISTANCE_NOTIFICATION_JOB
  )
  if (!queue) {
    throw new Error("Telegram Assistance notification queue unavailable")
  }

  const jobId = buildTelegramAssistanceNotificationJobId(payload.sessionId)
  await queue.add(TELEGRAM_ASSISTANCE_NOTIFICATION_JOB, payload, {
    jobId,
    attempts: 3,
    backoff: { type: "exponential", delay: 5000 },
    removeOnComplete: { age: 172800 },
    removeOnFail: { age: 604800 },
  })
  return { queued: true, confirmed: false }
}

export function buildTelegramAssistanceNotificationJobId(
  sessionId: string
): string {
  return `telegram-notification-${sessionId}`
}
