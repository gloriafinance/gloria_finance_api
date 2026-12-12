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
  MAX_PURCHASE_CONCEPTS,
  toAssistanceCountry,
  toAssistanceLocale,
} from "../services/AssistanceContract"
import {
  TELEGRAM_FLOWS,
  isActionAvailable,
  isComplete,
} from "../types/TelegramFlow.definition"
import {
  MAX_ATTACHMENTS,
  MAX_TOTAL_ATTACHMENT_BYTES,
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

const RESULT_TTL_SECONDS = 172800
const RESULT_KEY_PREFIX = "telegram:assistance:result:v2"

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
      await this.notify(session, text.rejected)
      return
    }
    if (!isActionAvailable(session.action)) {
      await this.notify(session, text.notAvailable)
      return
    }
    if (!(await this.selectionsAreActive(session))) {
      await this.notify(session, text.rejected)
      return
    }

    // Keep the generated payload temporarily for the future consumer.
    // If Telegram notification fails, retry without invoking Assistance again.
    const key = this.resultKey(session)
    if (await cache.get(key)) {
      await this.notify(session, text.generated)
      return
    }

    const lang = toAssistanceLocale(session.lang, session.country)
    const country = toAssistanceCountry(session.country)
    if (!lang || !country) {
      await this.notify(session, text.unsupportedRegion)
      return
    }

    const financialConcepts = (
      await catalogs.list(session.churchId, "PURCHASE", "FINANCIAL_CONCEPT")
    ).map((concept) => ({
      financialConceptId: concept.id,
      name: concept.label,
    }))
    if (!financialConcepts.length) {
      await this.notify(session, text.noConcepts)
      return
    }
    if (financialConcepts.length > MAX_PURCHASE_CONCEPTS) {
      await this.notify(session, text.rejected)
      return
    }

    const description = session.data.description?.trim()
    if (!description) {
      await this.notify(session, text.rejected)
      return
    }
    if (session.data.attachments.length > MAX_ATTACHMENTS) {
      await this.notify(session, text.rejected)
      return
    }

    const images: string[] = []
    let totalBytes = 0
    for (const file of session.data.attachments) {
      const { data } = await bot.downloadFile(file)
      totalBytes += Buffer.from(data, "base64").byteLength
      if (
        images.length + 1 > MAX_ATTACHMENTS ||
        totalBytes > MAX_TOTAL_ATTACHMENT_BYTES
      ) {
        await this.notify(session, text.rejected)
        return
      }
      images.push(data)
    }
    if (!images.length) {
      await this.notify(session, text.rejected)
      return
    }

    const result: GloriaAssistanceResponse = await assistance.generate({
      requestId: session.sessionId,
      operationType: "PURCHASE",
      lang,
      country,
      description,
      financialConcepts,
      images,
    })
    await cache.set(key, JSON.stringify(result), "EX", RESULT_TTL_SECONDS)
    await this.notify(session, text.generated)
  }

  private async selectionsAreActive(
    session: TelegramSession
  ): Promise<boolean> {
    for (const step of TELEGRAM_FLOWS[session.action] ?? []) {
      if (step.kind !== "catalog") continue
      const selected = session.data[step.field]
      if (!selected) return false
      const options = await this.deps.catalogs.list(
        session.churchId,
        session.action,
        step.key
      )
      if (!options.some((option) => option.id === selected)) return false
    }
    return true
  }

  private resultKey(session: TelegramSession): string {
    return (
      RESULT_KEY_PREFIX +
      ":" +
      [session.churchId, session.userId, session.sessionId]
        .map(encodeURIComponent)
        .join(":")
    )
  }

  private notify(session: TelegramSession, message: string): Promise<void> {
    return this.deps.bot.sendTelegramMessage(session.chatId, message)
  }
}
