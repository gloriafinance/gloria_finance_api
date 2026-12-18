import { QueueRegistry } from "@/package/queue/infrastructure/QueueRegistry"
import {
  buildTelegramAssistanceNotificationJobId,
  TELEGRAM_ASSISTANCE_NOTIFICATION_JOB,
  type TelegramAssistanceNotificationPayload,
} from "../jobs/TelegramAssistanceNotification.job"

export { buildTelegramAssistanceNotificationJobId } from "../jobs/TelegramAssistanceNotification.job"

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

  const jobId = buildTelegramAssistanceNotificationJobId(
    payload.sessionId,
    payload.deliveryId
  )
  const existing = await queue.getJob(jobId)
  if (existing) {
    const state = await existing.getState()
    if (
      state === "waiting" ||
      state === "active" ||
      state === "delayed" ||
      state === "prioritized"
    ) {
      return { queued: false, confirmed: false }
    }
    if (state === "completed") {
      const existingData = existing.data as {
        stateKey?: unknown
        deliveryId?: unknown
      }
      if (
        existingData.stateKey === payload.stateKey &&
        existingData.deliveryId === payload.deliveryId
      ) {
        return { queued: false, confirmed: true }
      }
      await existing.remove()
    }
    if (state === "failed") await existing.remove()
  }
  await queue.add(TELEGRAM_ASSISTANCE_NOTIFICATION_JOB, payload, {
    jobId,
    attempts: 3,
    backoff: { type: "exponential", delay: 5000 },
    removeOnComplete: { age: 172800 },
    removeOnFail: { age: 604800 },
  })
  return { queued: true, confirmed: false }
}
