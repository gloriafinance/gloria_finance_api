import Redis from "ioredis"
import { readRedisConnectionOptions } from "@/Shared/helpers/ReadRedisConnectionOptions.helper"
import type { IJob } from "@/package/queue/domain"
import { QueueRegistry } from "@/package/queue/infrastructure/QueueRegistry"
import { TelegramChatBotService } from "../services/ChatBot.service"
import {
  GloriaAssistanceClient,
  type GloriaAssistanceResponse,
} from "../services/GloriaAssistance.client"
import {
  TELEGRAM_ASSISTANCE_JOB,
  buildTelegramAccess,
  buildTelegramCatalogs,
} from "../services/TelegramFlow.factory"
import type { TelegramAccess } from "../services/TelegramAccess.service"
import type { TelegramFinancialCatalogs } from "../services/chatbot/FinancialTools"
import {
  isComplete,
  type CatalogStep,
  type TelegramSession,
} from "../types/TelegramFlow.type"
import { telegramFlowText } from "../localization/TelegramFlow.localization"

export type TelegramAssistanceDependencies = {
  bot: Pick<TelegramChatBotService, "sendTelegramMessage" | "downloadFile">
  access: TelegramAccess
  catalogs: TelegramFinancialCatalogs
  assistance: Pick<GloriaAssistanceClient, "generate">
  cache: Pick<Redis, "get" | "set">
  isFinalAttempt: (sessionId: string) => Promise<boolean>
}

const isFinalAttempt = async (sessionId: string): Promise<boolean> => {
  // BullMQ increments attemptsMade after the processor throws.
  const job = await QueueRegistry.getInstance()
    .getQueue(TELEGRAM_ASSISTANCE_JOB)
    ?.getJob(sessionId)
  return Boolean(job && job.attemptsMade + 1 >= (job.opts.attempts ?? 1))
}

export class TelegramAssistanceJob implements IJob {
  private readonly deps: TelegramAssistanceDependencies

  constructor(deps: Partial<TelegramAssistanceDependencies> = {}) {
    this.deps = {
      bot: deps.bot ?? new TelegramChatBotService(),
      access: deps.access ?? buildTelegramAccess(),
      catalogs: deps.catalogs ?? buildTelegramCatalogs(),
      assistance: deps.assistance ?? new GloriaAssistanceClient(),
      cache:
        deps.cache ??
        new Redis({
          ...readRedisConnectionOptions(),
          maxRetriesPerRequest: 1,
        }),
      isFinalAttempt: deps.isFinalAttempt ?? isFinalAttempt,
    }
  }

  async handle(session: TelegramSession): Promise<void> {
    try {
      await this.process(session)
    } catch (error) {
      // Best effort only: the failed job remains available for support.
      try {
        if (await this.deps.isFinalAttempt(session.sessionId)) {
          if (await this.deps.access.can(session, session.action)) {
            await this.deps.bot.sendTelegramMessage(
              session.chatId,
              telegramFlowText(session.lang).failed
            )
          }
        }
      } catch {
        // Preserve the original processing error, not a notification error.
      }
      throw error
    }
  }

  private async process(session: TelegramSession): Promise<void> {
    if (!session.ready || !isComplete(session))
      throw new Error("Incomplete Telegram assistance job")
    const { bot, access, catalogs, assistance, cache } = this.deps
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
      if (
        selected &&
        !(await catalogs.list(session.churchId, session.action, step)).some(
          (option) => option.id === selected
        )
      ) {
        await bot.sendTelegramMessage(session.chatId, text.rejected)
        return
      }
    }

    // Keep the generated payload temporarily for the future consumer.
    // If Telegram notification fails, retry without invoking Assistance again.
    const key =
      "telegram:assistance:result:" +
      [session.churchId, session.userId, session.sessionId]
        .map(encodeURIComponent)
        .join(":")
    const existing = await cache.get(key)
    if (!existing) {
      const attachments: { mimeType: string; data: string }[] = []
      for (const file of session.data.attachments)
        attachments.push(await bot.downloadFile(file))
      const result: GloriaAssistanceResponse = await assistance.generate({
        requestId: session.sessionId,
        action: session.action,
        churchId: session.churchId,
        userId: session.userId,
        costCenterId: session.data.costCenterId,
        availabilityAccountId: session.data.availabilityAccountId,
        financialConceptId: session.data.financialConceptId,
        attachments,
      })
      await cache.set(key, JSON.stringify(result), "EX", 172800)
    }
    // No calls to RecordPurchase or CreateFinancialRecordJob in this PR.
    await bot.sendTelegramMessage(session.chatId, text.generated)
  }
}
