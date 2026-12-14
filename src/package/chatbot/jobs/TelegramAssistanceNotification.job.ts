import Redis from "ioredis"
import { UnrecoverableError } from "bullmq"
import type { IJob } from "@/package/queue/domain"
import { Logger } from "@/Shared/adapter"
import { readRedisConnectionOptions } from "@/Shared/helpers/ReadRedisConnectionOptions.helper"
import { TelegramChatBotService } from "../services/ChatBot.service"
import {
  markTelegramNotificationStatus,
  parseTelegramAssistanceState,
  type TelegramAssistanceCache,
} from "../services/TelegramAssistanceState"

export const TELEGRAM_ASSISTANCE_NOTIFICATION_JOB =
  "TelegramAssistanceNotificationJob"

export class TelegramAssistanceNotificationJob
  extends TelegramChatBotService
  implements IJob
{
  private logger = Logger(TelegramAssistanceNotificationJob.name)

  constructor(
    private readonly cache: TelegramAssistanceCache = new Redis({
      ...readRedisConnectionOptions(),
      maxRetriesPerRequest: 1,
    })
  ) {
    super()
  }

  async handle(args: TelegramAssistanceNotificationPayload): Promise<void> {
    if (!isTelegramAssistanceNotificationPayload(args)) {
      throw new UnrecoverableError(
        "Invalid Telegram Assistance notification payload"
      )
    }

    const raw = await this.cache.get(args.stateKey)
    if (!raw) {
      throw new UnrecoverableError(
        "Telegram Assistance notification state is missing"
      )
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new UnrecoverableError(
        "Telegram Assistance notification state is invalid"
      )
    }

    const state = parseTelegramAssistanceState(parsed)
    if (!state) {
      throw new UnrecoverableError(
        "Telegram Assistance notification state is invalid"
      )
    }
    if (state.notification.status === "DELIVERED") return

    const markedDelivering = await markTelegramNotificationStatus(
      this.cache,
      args.stateKey,
      "DELIVERING"
    )
    if (!markedDelivering) {
      throw new Error(
        "Telegram Assistance notification state could not be updated"
      )
    }

    await this.sendTelegramMessage(args.chatId, args.message)

    const markedDelivered = await markTelegramNotificationStatus(
      this.cache,
      args.stateKey,
      "DELIVERED"
    )
    if (!markedDelivered) {
      throw new Error(
        "Telegram Assistance notification state could not be updated"
      )
    }

    this.logger.info("telegram.assistance.notification.delivered", {
      sessionId: args.sessionId,
      correlationId: args.correlationId,
      stateKey: args.stateKey,
    })
  }
}

export type TelegramAssistanceNotificationPayload = {
  chatId: string
  message: string
  stateKey: string
  sessionId: string
  correlationId: string
}

function isTelegramAssistanceNotificationPayload(
  value: unknown
): value is TelegramAssistanceNotificationPayload {
  if (!isRecord(value)) return false
  const payload = value
  return (
    typeof payload.chatId === "string" &&
    payload.chatId.length > 0 &&
    typeof payload.message === "string" &&
    payload.message.length > 0 &&
    typeof payload.stateKey === "string" &&
    payload.stateKey.length > 0 &&
    typeof payload.sessionId === "string" &&
    payload.sessionId.length > 0 &&
    typeof payload.correlationId === "string" &&
    payload.correlationId.length > 0
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}
