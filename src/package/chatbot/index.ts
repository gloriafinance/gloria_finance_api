export * from "./GenerateTelegramConnectToken"
export * from "./LinkTelegramAccount"
export * from "./TelegramLinkCache"
export * from "./localization/TelegramLinkReply.localization"
export { TelegramChatBotService } from "./services/ChatBot.service"

import Redis from "ioredis"
import { UnrecoverableError } from "bullmq"
import type { IJob } from "@/package/queue/domain"
import { Logger } from "@/Shared/adapter"
import { readRedisConnectionOptions } from "@/Shared/helpers/ReadRedisConnectionOptions.helper"
import { TelegramChatBotService } from "@/package/chatbot/services/ChatBot.service"
import {
  markTelegramNotificationStatus,
  parseTelegramAssistanceState,
  type TelegramAssistanceCache,
} from "./services/TelegramAssistanceState"

export class TelegramNotificationJob
  extends TelegramChatBotService
  implements IJob
{
  private logger = Logger(TelegramNotificationJob.name)

  constructor(
    private readonly cache: TelegramAssistanceCache = new Redis({
      ...readRedisConnectionOptions(),
      maxRetriesPerRequest: 1,
    })
  ) {
    super()
  }

  async handle(args: TelegramNotificationPayload): Promise<void> {
    if (!isTelegramNotificationPayload(args))
      throw new UnrecoverableError("Invalid Telegram notification payload")

    const raw = await this.cache.get(args.stateKey)
    if (!raw)
      throw new UnrecoverableError("Telegram notification state is missing")
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new UnrecoverableError("Telegram notification state is invalid")
    }
    const state = parseTelegramAssistanceState(parsed)
    if (!state)
      throw new UnrecoverableError("Telegram notification state is invalid")
    if (state.notification.status === "DELIVERED") return

    await markTelegramNotificationStatus(
      this.cache,
      args.stateKey,
      "DELIVERING"
    )
    await this.sendTelegramMessage(args.chatId, args.message)
    const marked = await markTelegramNotificationStatus(
      this.cache,
      args.stateKey,
      "DELIVERED"
    )
    if (!marked)
      throw new Error("Telegram notification state could not be updated")
    this.logger.info("telegram.notification.delivered", {
      sessionId: args.sessionId,
      correlationId: args.correlationId,
      stateKey: args.stateKey,
    })
  }
}

export type TelegramNotificationPayload = {
  chatId: string
  message: string
  stateKey: string
  sessionId: string
  correlationId: string
}

function isTelegramNotificationPayload(
  value: unknown
): value is TelegramNotificationPayload {
  if (!value || typeof value !== "object") return false
  const payload = value as Record<string, unknown>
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
