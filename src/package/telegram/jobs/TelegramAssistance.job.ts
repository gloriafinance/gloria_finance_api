import Redis from "ioredis"
import { readRedisConnectionOptions } from "@/Shared/helpers/ReadRedisConnectionOptions.helper"
import type { IJob } from "@/package/queue/domain"
import { TelegramChatBotService } from "../services/ChatBot.service"
import { GloriaAssistanceClient, type GloriaAssistanceResponse } from "../services/GloriaAssistance.client"
import { buildTelegramAccess, buildTelegramCatalogs } from "../services/TelegramFlow.factory"
import { isComplete, type TelegramSession, type CatalogStep } from "../types/TelegramFlow.type"
import { telegramFlowText } from "../localization/TelegramFlow.localization"

export class TelegramAssistanceJob implements IJob {
  private readonly redis = new Redis({ ...readRedisConnectionOptions(), maxRetriesPerRequest: 1 })

  async handle(session: TelegramSession): Promise<void> {
    if (!session.ready || !isComplete(session)) throw new Error("Incomplete Telegram assistance job")
    const bot = new TelegramChatBotService()
    const access = buildTelegramAccess()
    const catalogs = buildTelegramCatalogs()
    const text = telegramFlowText(session.lang)

    if (!(await access.can(session, session.action))) {
      await bot.sendTelegramMessage(session.chatId, text.rejected)
      return
    }
    const selections: [CatalogStep, string | undefined][] = [
      ["COST_CENTER", session.data.costCenterId],
      ["AVAILABILITY_ACCOUNT", session.data.availabilityAccountId],
      ["FINANCIAL_CONCEPT", session.data.financialConceptId],
    ]
    for (const [step, selected] of selections) {
      if (selected && !(await catalogs.list(session.churchId, session.action, step))
          .some(option => option.id === selected)) {
        await bot.sendTelegramMessage(session.chatId, text.rejected)
        return
      }
    }

    // Keep the generated payload temporarily for the future consumer.
    // If Telegram notification fails, retry without invoking Assistance again.
    const key = "telegram:assistance:result:" + [session.churchId, session.userId, session.sessionId]
      .map(encodeURIComponent).join(":")
    const existing = await this.redis.get(key)
    if (!existing) {
      const attachments: { mimeType: string; data: string }[] = []
      for (const file of session.data.attachments) attachments.push(await bot.downloadFile(file))
      const result: GloriaAssistanceResponse = await new GloriaAssistanceClient().generate({
        requestId: session.sessionId,
        action: session.action,
        churchId: session.churchId,
        userId: session.userId,
        costCenterId: session.data.costCenterId,
        availabilityAccountId: session.data.availabilityAccountId,
        financialConceptId: session.data.financialConceptId,
        attachments,
      })
      await this.redis.set(key, JSON.stringify(result), "EX", 172800)
    }
    // No calls to RecordPurchase or CreateFinancialRecordJob in this PR.
    await bot.sendTelegramMessage(session.chatId, text.generated)
  }
}

