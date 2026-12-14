import Redis from "ioredis"
import { Logger } from "@/Shared/adapter"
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
  type TelegramOption,
  type TelegramSession,
} from "../types/TelegramFlow.type"
import {
  telegramAssistanceResult,
  telegramFlowText,
  telegramManualConceptSelectionMessage,
} from "../localization/TelegramFlow.localization"
import {
  logErrorMessage,
  telegramLogContext,
} from "../services/TelegramLogContext"
import {
  TelegramPendingOperationService,
  type TelegramPendingOperationStore,
  buildPendingConceptKeyboard,
} from "../services/TelegramPendingOperation.service"
import type { TelegramPendingOperation } from "../types/TelegramPendingOperation.type"

export type TelegramAssistanceDependencies = {
  bot: Pick<
    TelegramChatBotService,
    "sendTelegramMessage" | "downloadFile" | "sendOptions"
  >
  access: TelegramAccess
  catalogs: TelegramFinancialCatalogs
  assistance: Pick<GloriaAssistanceClient, "generate">
  cache: Pick<Redis, "get" | "set">
  isFinalAttempt: (sessionId: string) => Promise<boolean>
  pendingOperations: TelegramPendingOperationStore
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
  private readonly logger = Logger(TelegramAssistanceJob.name)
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
      pendingOperations:
        deps.pendingOperations ?? TelegramPendingOperationService.getInstance(),
    }
  }

  async handle(session: TelegramSession): Promise<void> {
    this.logger.info("telegram.assistance.started", {
      ...telegramLogContext(session),
      attachments: session.data.attachments.length,
      descriptionLength: session.data.description?.trim().length ?? 0,
    })

    try {
      await this.process(session)
    } catch (error) {
      await this.notifyFailureBestEffort(session, error)
      throw error
    }
  }

  private async notifyFailureBestEffort(
    session: TelegramSession,
    error: unknown
  ): Promise<void> {
    const context = telegramLogContext(session)
    const message = logErrorMessage(error)
    this.logger.error("telegram.assistance.failed", {
      ...context,
      error: message,
    })

    // Best effort only: the failed job remains available for support.
    try {
      await this.notifyFailure(session, message)
    } catch (notifyError) {
      this.logger.error("telegram.assistance.failure_notification_failed", {
        ...context,
        error: logErrorMessage(notifyError),
      })
    }
  }

  private async notifyFailure(
    session: TelegramSession,
    errorMessage: string
  ): Promise<void> {
    const context = telegramLogContext(session)

    if (!(await this.deps.isFinalAttempt(session.sessionId))) {
      this.logger.warn("telegram.assistance.retry_scheduled", {
        ...context,
        error: errorMessage,
      })
      return
    }

    if (!(await this.deps.access.can(session, session.action))) {
      this.logger.warn("telegram.assistance.failure_not_notified", {
        ...context,
        reason: "permission_revoked",
      })
      return
    }

    await this.deps.bot.sendTelegramMessage(
      session.chatId,
      telegramFlowText(session.lang).failed
    )
    this.logger.info("telegram.assistance.failure_notified", context)
  }

  private async process(session: TelegramSession): Promise<void> {
    if (!session.ready || !isComplete(session)) {
      this.logger.error("telegram.assistance.incomplete", {
        ...telegramLogContext(session),
        ready: session.ready,
      })
      throw new Error("Incomplete Telegram assistance job")
    }
    const { bot, access, catalogs, assistance, cache } = this.deps
    const text = telegramFlowText(session.lang)
    const context = telegramLogContext(session)

    if (!(await access.can(session, session.action))) {
      this.logger.warn("telegram.assistance.rejected", {
        ...context,
        reason: "permission_revoked",
      })
      await this.notify(session, text.rejected)
      return
    }
    if (!isActionAvailable(session.action)) {
      this.logger.warn("telegram.assistance.rejected", {
        ...context,
        reason: "action_unavailable",
      })
      await this.notify(session, text.notAvailable)
      return
    }

    const existing = await this.deps.pendingOperations.get(session.sessionId)
    if (
      existing &&
      existing.churchId === session.churchId &&
      existing.userId === session.userId &&
      existing.chatId === session.chatId
    ) {
      if (existing.status === "RESOLVED" || existing.status === "CANCELLED") {
        this.logger.info("telegram.assistance.pending_already_handled", {
          ...context,
          status: existing.status,
        })
        return
      }
      if (existing.expiresAt > Date.now()) {
        this.logger.info(
          "telegram.assistance.recovering_pending_prompt",
          context
        )
        // Reuse the persisted options, page and revision so the rendered
        // keyboard cannot drift from the catalog used to resolve callbacks.
        await this.sendPendingConceptPrompt(session, existing, text)
        return
      }
    }

    if (!(await this.selectionsAreActive(session))) {
      await this.notify(session, text.rejected)
      return
    }

    const lang = toAssistanceLocale(session.lang, session.country)
    const country = toAssistanceCountry(session.country)
    if (!lang || !country) {
      this.logger.warn("telegram.assistance.rejected", {
        ...context,
        reason: "unsupported_region",
      })
      await this.notify(session, text.unsupportedRegion)
      return
    }

    const conceptOptions = await catalogs.list(
      session.churchId,
      session.action,
      "FINANCIAL_CONCEPT"
    )
    const financialConcepts = conceptOptions.map((concept) => ({
      financialConceptId: concept.id,
      name: concept.label,
      ...(concept.description ? { description: concept.description } : {}),
    }))
    if (!financialConcepts.length) {
      this.logger.warn("telegram.assistance.rejected", {
        ...context,
        reason: "no_concepts",
      })
      await this.notify(session, text.noConcepts)
      return
    }
    if (financialConcepts.length > MAX_PURCHASE_CONCEPTS) {
      this.logger.warn("telegram.assistance.rejected", {
        ...context,
        reason: "too_many_concepts",
        count: financialConcepts.length,
      })
      await this.notify(session, text.rejected)
      return
    }

    // Keep the generated payload temporarily for the future consumer.
    // If Telegram notification fails, retry without invoking Assistance again.
    const key = this.resultKey(session)
    const cached = await cache.get(key)
    if (cached) {
      this.logger.info("telegram.assistance.cache_hit", context)
      let result: GloriaAssistanceResponse
      try {
        const parsed = JSON.parse(cached)
        if (!parsed || typeof parsed !== "object" || !("status" in parsed)) {
          throw new Error("Invalid cached assistance payload")
        }
        result = parsed as GloriaAssistanceResponse
      } catch (error) {
        this.logger.error("telegram.assistance.cache_invalid", {
          ...context,
          error: logErrorMessage(error),
        })
        await this.notify(session, text.generated)
        return
      }

      if (this.isManualConceptSelectionRequired(result)) {
        await this.handleManualConceptSelection(
          session,
          result,
          conceptOptions,
          text
        )
        return
      }
      await this.notify(
        session,
        this.resultMessage(session, result, financialConcepts)
      )
      return
    }

    const description = session.data.description?.trim()
    if (!description) {
      this.logger.warn("telegram.assistance.rejected", {
        ...context,
        reason: "missing_description",
      })
      await this.notify(session, text.rejected)
      return
    }
    if (session.data.attachments.length > MAX_ATTACHMENTS) {
      this.logger.warn("telegram.assistance.rejected", {
        ...context,
        reason: "too_many_attachments",
        count: session.data.attachments.length,
      })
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
        this.logger.warn("telegram.assistance.rejected", {
          ...context,
          reason: "attachments_too_large",
          count: images.length + 1,
          bytes: totalBytes,
        })
        await this.notify(session, text.rejected)
        return
      }
      images.push(data)
    }
    if (!images.length) {
      this.logger.warn("telegram.assistance.rejected", {
        ...context,
        reason: "no_attachments",
      })
      await this.notify(session, text.rejected)
      return
    }
    this.logger.info("telegram.assistance.attachments_downloaded", {
      ...context,
      count: images.length,
      bytes: totalBytes,
    })

    this.logger.info("telegram.assistance.requesting", {
      ...context,
      concepts: financialConcepts.length,
      images: images.length,
      bytes: totalBytes,
    })
    const startedAt = Date.now()
    const result: GloriaAssistanceResponse = await assistance.generate({
      requestId: session.sessionId,
      operationType: "PURCHASE",
      lang,
      country,
      description,
      financialConcepts,
      images,
    })
    const durationMs = Date.now() - startedAt
    this.logger.info("telegram.assistance.generated", {
      ...context,
      status: result.status,
      currency: result.purchase?.currency ?? null,
      total: result.purchase?.total ?? null,
      items: result.purchase?.items.length ?? 0,
      issues: result.issues.length,
      financialConceptStatus:
        result.financialConcept?.status ?? "NOT_EVALUATED",
      financialConceptId: result.financialConcept?.financialConceptId ?? null,
      durationMs,
    })
    await cache.set(key, JSON.stringify(result), "EX", RESULT_TTL_SECONDS)
    this.logger.debug("telegram.assistance.result_cached", {
      ...context,
      status: result.status,
    })

    if (this.isManualConceptSelectionRequired(result)) {
      await this.handleManualConceptSelection(
        session,
        result,
        conceptOptions,
        text
      )
      return
    }

    await this.notify(
      session,
      this.resultMessage(session, result, financialConcepts)
    )
  }

  private isManualConceptSelectionRequired(
    result: GloriaAssistanceResponse
  ): boolean {
    return (
      result.status === "VALID" &&
      (result.financialConcept?.status === "UNDEFINED" ||
        result.financialConcept?.status === "ERROR")
    )
  }

  private async handleManualConceptSelection(
    session: TelegramSession,
    result: GloriaAssistanceResponse,
    options: TelegramOption[],
    text: ReturnType<typeof telegramFlowText>
  ): Promise<void> {
    const context = telegramLogContext(session)
    const now = Date.now()
    const pendingOperation: TelegramPendingOperation = {
      sessionId: session.sessionId,
      requestId: result.requestId,
      operationType: session.action,
      churchId: session.churchId,
      userId: session.userId,
      chatId: session.chatId,
      telegramUserId: session.telegramUserId,
      memberId: session.memberId,
      costCenterId: session.data.costCenterId!,
      availabilityAccountId: session.data.availabilityAccountId!,
      description: session.data.description!.trim(),
      attachments: session.data.attachments,
      assistanceResponse: result,
      options,
      status: "PENDING",
      revision: 0,
      page: 0,
      createdAt: now,
      expiresAt: now + RESULT_TTL_SECONDS * 1000,
    }

    const created = await this.deps.pendingOperations.create(pendingOperation)
    const activeOp = created
      ? pendingOperation
      : ((await this.deps.pendingOperations.get(session.sessionId)) ??
        pendingOperation)

    if (activeOp.status === "RESOLVED" || activeOp.status === "CANCELLED") {
      this.logger.info("telegram.assistance.pending_already_handled", {
        ...context,
        status: activeOp.status,
      })
      return
    }

    this.logger.info("telegram.assistance.manual_concept_required", {
      ...context,
      optionsCount: activeOp.options.length,
    })

    await this.sendPendingConceptPrompt(session, activeOp, text)
  }

  private async sendPendingConceptPrompt(
    session: TelegramSession,
    operation: TelegramPendingOperation,
    text: ReturnType<typeof telegramFlowText>
  ): Promise<void> {
    let promptMessage = telegramManualConceptSelectionMessage(
      session.lang,
      operation.assistanceResponse
    )
    if (!operation.options.length) {
      promptMessage += "\n" + text.empty
    }
    const keyboard = buildPendingConceptKeyboard(operation, text)
    await this.deps.bot.sendOptions(session.chatId, promptMessage, keyboard)
  }

  private resultMessage(
    session: TelegramSession,
    result: GloriaAssistanceResponse,
    financialConcepts: {
      financialConceptId: string
      name: string
      description?: string
    }[]
  ): string {
    const concept = result.financialConcept
    const name = concept?.financialConceptId
      ? financialConcepts.find(
          (item) => item.financialConceptId === concept.financialConceptId
        )?.name
      : undefined
    return telegramAssistanceResult(session.lang, {
      ...result,
      financialConcept: concept ? { ...concept, name } : undefined,
    })
  }

  private async selectionsAreActive(
    session: TelegramSession
  ): Promise<boolean> {
    const context = telegramLogContext(session)
    for (const step of TELEGRAM_FLOWS[session.action] ?? []) {
      if (step.kind !== "catalog") continue
      const selected = session.data[step.field]
      if (!selected) {
        this.logger.warn("telegram.assistance.catalog_inactive", {
          ...context,
          step: step.key,
          reason: "missing",
        })
        return false
      }
      const options = await this.deps.catalogs.list(
        session.churchId,
        session.action,
        step.key
      )
      if (!options.some((option) => option.id === selected)) {
        this.logger.warn("telegram.assistance.catalog_inactive", {
          ...context,
          step: step.key,
          reason: "not_active",
        })
        return false
      }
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
