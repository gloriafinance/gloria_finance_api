import Redis from "ioredis"
import { UnrecoverableError } from "bullmq"
import { Logger } from "@/Shared/adapter"
import { readRedisConnectionOptions } from "@/Shared/helpers/ReadRedisConnectionOptions.helper"
import type { IJob } from "@/package/queue/domain"
import { QueueRegistry } from "@/package/queue/infrastructure/QueueRegistry"
import { TelegramChatBotService } from "../services/ChatBot.service"
import {
  GloriaAssistanceClient,
  GloriaAssistanceError,
  validateGloriaAssistanceResponse,
  type GloriaAssistanceFinancialConcept,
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
  type TelegramAssistanceJobData,
  type TelegramOption,
  type TelegramSession,
} from "../types/TelegramFlow.type"
import {
  telegramAssistanceResult,
  telegramAssistanceFailureMessage,
  telegramFlowText,
  telegramManualConceptSelectionMessage,
} from "../localization/TelegramFlow.localization"
import {
  dispatchTelegramNotification,
  type TelegramNotificationDispatchResult,
} from "../services/TelegramNotificationDispatcher"
import {
  markTelegramNotificationStatus,
  parseTelegramAssistanceState,
  type TelegramAssistanceCache,
  type TelegramAssistanceFailureCategory,
  type TelegramAssistanceFailureState,
  type TelegramNotification,
  type ParsedTelegramAssistanceState,
  type TelegramAssistanceSuccessState,
} from "../services/TelegramAssistanceState"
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
  cache: TelegramAssistanceCache
  isFinalAttempt: (jobId: string) => Promise<boolean>
  notify: (
    payload: Parameters<typeof dispatchTelegramNotification>[0]
  ) => Promise<TelegramNotificationDispatchResult>
  pendingOperations: TelegramPendingOperationStore
}

const RESULT_TTL_SECONDS = 172800
const RESULT_KEY_PREFIX = "telegram:assistance:state:v4"
const LEGACY_RESULT_KEY_PREFIX = "telegram:assistance:state:v3"

const isFinalAttempt = async (jobId: string): Promise<boolean> => {
  // BullMQ increments attemptsMade after the processor throws.
  const job = await QueueRegistry.getInstance()
    .getQueue(TELEGRAM_ASSISTANCE_JOB)
    ?.getJob(jobId)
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
      notify:
        deps.notify ??
        (async (payload) => {
          await (deps.bot ?? new TelegramChatBotService()).sendTelegramMessage(
            payload.chatId,
            payload.message
          )
          return { queued: false, confirmed: true }
        }),
      pendingOperations:
        deps.pendingOperations ?? TelegramPendingOperationService.getInstance(),
    }
  }

  async handle(session: TelegramAssistanceJobData): Promise<void> {
    this.logger.info("telegram.assistance.started", {
      ...telegramLogContext(session),
      attachments: session.data.attachments.length,
      descriptionLength: session.data.description?.trim().length ?? 0,
    })

    try {
      await this.process(session)
    } catch (error) {
      if (error instanceof TelegramNotificationDeliveryError) throw error.cause
      const terminalError = await this.handleProcessingFailure(session, error)
      throw terminalError
    }
  }

  private async process(session: TelegramAssistanceJobData): Promise<void> {
    if (!session.ready || !isComplete(session)) {
      this.logger.error("telegram.assistance.incomplete", {
        ...telegramLogContext(session),
        ready: session.ready,
      })
      throw new TelegramAssistanceProcessingError(
        "Incomplete Telegram assistance job"
      )
    }
    const { bot, access, catalogs, assistance, cache } = this.deps
    const text = telegramFlowText(session.lang)
    const context = telegramLogContext(session)

    if (!(await access.can(session, session.action))) {
      this.logger.warn("telegram.assistance.rejected", {
        ...context,
        reason: "permission_revoked",
      })
      await this.notifyImmediate(session, text.rejected)
      return
    }
    if (!isActionAvailable(session.action)) {
      this.logger.warn("telegram.assistance.rejected", {
        ...context,
        reason: "action_unavailable",
      })
      await this.notifyImmediate(session, text.notAvailable)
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
      await this.notifyImmediate(session, text.rejected)
      return
    }

    const lang = toAssistanceLocale(session.lang, session.country)
    const country = toAssistanceCountry(session.country)
    if (!lang || !country) {
      this.logger.warn("telegram.assistance.rejected", {
        ...context,
        reason: "unsupported_region",
      })
      await this.notifyImmediate(session, text.unsupportedRegion)
      return
    }

    // Keep the validated result temporarily so notification delivery can be
    // retried without invoking Assistance again.
    const key = this.resultKey(session)
    const legacyKey = this.resultKey(session, LEGACY_RESULT_KEY_PREFIX)
    let cachedKey = key
    let cached = await cache.get(key)
    if (!cached) {
      cachedKey = legacyKey
      cached = await cache.get(legacyKey)
    }
    if (cached) {
      this.logger.info("telegram.assistance.cache_hit", context)
      const state = this.parseCachedState(cached)
      if (!state) {
        throw new TelegramAssistanceProcessingError(
          "Cached Gloria Assistance result is invalid"
        )
      }
      this.logger.info("telegram.assistance.state_loaded", {
        ...context,
        state: state.kind,
        notificationStatus: state.notification.status,
      })
      if (state.kind === "FAILURE") {
        const shouldRetryGeneration =
          state.version === 4
            ? state.generationStatus === "RETRYABLE"
            : state.retryable &&
              !(await this.deps.isFinalAttempt(session.jobId))
        if (shouldRetryGeneration) {
          this.logger.info("telegram.assistance.retrying_generation", {
            ...context,
            errorCode: state.errorCode,
          })
        } else {
          const terminalState = await this.ensureTerminalFailureState(
            session,
            key,
            state
          )
          await this.removeLegacyState(cachedKey, key)
          await this.notifyStoredFailure(session, key, terminalState)
          return
        }
      } else {
        const historicalConcepts =
          state.version === 4 ? state.financialConcepts : undefined
        const result = this.validateCachedResult(
          state.result,
          historicalConcepts?.map((concept) => concept.financialConceptId)
        )
        const concepts = historicalConcepts
          ? historicalConcepts
          : await this.loadFinancialConcepts(session)
        const conceptOptions = concepts.map((concept) => ({
          id: concept.financialConceptId,
          label: concept.name,
          ...(concept.description ? { description: concept.description } : {}),
        }))
        const currentState = await this.ensureSuccessState(
          session,
          key,
          state,
          result,
          concepts
        )
        await this.removeLegacyState(cachedKey, key)
        this.logger.info("telegram.assistance.cached_result_validated", {
          ...context,
          assistanceRequestId: result.requestId,
          notificationStatus: state.notification.status,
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
        await this.notifyStoredResult(
          session,
          key,
          currentState,
          currentState.notification.message
        )
        return
      }
      /* The cache contains only a retryable failure here; continue with the
       * generation path below. */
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
      await this.notifyImmediate(session, text.noConcepts)
      return
    }
    if (financialConcepts.length > MAX_PURCHASE_CONCEPTS) {
      this.logger.warn("telegram.assistance.rejected", {
        ...context,
        reason: "too_many_concepts",
        count: financialConcepts.length,
      })
      await this.notifyImmediate(session, text.rejected)
      return
    }

    const description = session.data.description?.trim()
    if (!description) {
      this.logger.warn("telegram.assistance.rejected", {
        ...context,
        reason: "missing_description",
      })
      await this.notifyImmediate(session, text.rejected)
      return
    }
    if (session.data.attachments.length > MAX_ATTACHMENTS) {
      this.logger.warn("telegram.assistance.rejected", {
        ...context,
        reason: "too_many_attachments",
        count: session.data.attachments.length,
      })
      await this.notifyImmediate(session, text.rejected)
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
        await this.notifyImmediate(session, text.rejected)
        return
      }
      images.push(data)
    }
    if (!images.length) {
      this.logger.warn("telegram.assistance.rejected", {
        ...context,
        reason: "no_attachments",
      })
      await this.notifyImmediate(session, text.rejected)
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
    const generatedResult: GloriaAssistanceResponse = await assistance.generate(
      {
        requestId: session.requestId,
        correlationId: session.correlationId,
        operationType: "PURCHASE",
        lang,
        country,
        description,
        financialConcepts,
        images,
      }
    )
    const result = this.validateCachedResult(
      generatedResult,
      financialConcepts.map((concept) => concept.financialConceptId)
    )
    const durationMs = Date.now() - startedAt
    this.logger.info("telegram.assistance.generated", {
      ...context,
      assistanceRequestId: result.requestId,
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
    const state: TelegramAssistanceSuccessState = {
      version: 4,
      kind: "SUCCESS",
      generationStatus: "COMPLETED",
      result,
      financialConcepts,
      notification: {
        ...this.buildNotification(
          session,
          this.resultMessage(session, result, financialConcepts)
        ),
      },
    }
    await cache.set(key, JSON.stringify(state), "EX", RESULT_TTL_SECONDS)
    await this.removeLegacyState(cachedKey, key)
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

    await this.notifyStoredResult(
      session,
      key,
      state,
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

  private parseCachedState(
    raw: string
  ): ParsedTelegramAssistanceState | undefined {
    try {
      return parseTelegramAssistanceState(JSON.parse(raw))
    } catch {
      return undefined
    }
  }

  private validateCachedResult(
    result: unknown,
    financialConceptIds?: readonly string[]
  ): GloriaAssistanceResponse {
    return validateGloriaAssistanceResponse(result, financialConceptIds)
  }

  private async loadFinancialConcepts(
    session: TelegramAssistanceJobData
  ): Promise<GloriaAssistanceFinancialConcept[]> {
    const concepts = await this.deps.catalogs.list(
      session.churchId,
      session.action,
      "FINANCIAL_CONCEPT"
    )
    return concepts.map((concept) => ({
      financialConceptId: concept.id,
      name: concept.label,
      ...(concept.description ? { description: concept.description } : {}),
    }))
  }

  private buildNotification(
    session: TelegramAssistanceJobData,
    message: string
  ): TelegramNotification {
    return {
      status: "PENDING",
      updatedAt: Date.now(),
      churchId: session.churchId,
      userId: session.userId,
      chatId: session.chatId,
      telegramUserId: session.telegramUserId,
      ...(session.memberId ? { memberId: session.memberId } : {}),
      action: session.action,
      sessionId: session.sessionId,
      correlationId: session.correlationId,
      message,
    }
  }

  private async ensureSuccessState(
    session: TelegramAssistanceJobData,
    key: string,
    state: Extract<ParsedTelegramAssistanceState, { kind: "SUCCESS" }>,
    result: GloriaAssistanceResponse,
    financialConcepts: GloriaAssistanceFinancialConcept[]
  ): Promise<TelegramAssistanceSuccessState> {
    if (state.version === 4) return state as TelegramAssistanceSuccessState

    const migrated: TelegramAssistanceSuccessState = {
      version: 4,
      kind: "SUCCESS",
      generationStatus: "COMPLETED",
      result,
      financialConcepts,
      notification: {
        ...this.buildNotification(
          session,
          this.resultMessage(session, result, financialConcepts)
        ),
        status: state.notification.status,
        updatedAt: state.notification.updatedAt,
      },
    }
    await this.deps.cache.set(
      key,
      JSON.stringify(migrated),
      "EX",
      RESULT_TTL_SECONDS
    )
    return migrated
  }

  private async ensureTerminalFailureState(
    session: TelegramAssistanceJobData,
    key: string,
    state: Extract<ParsedTelegramAssistanceState, { kind: "FAILURE" }>
  ): Promise<TelegramAssistanceFailureState> {
    if (state.version === 4) {
      if (state.generationStatus === "TERMINAL") return state
      const terminal = { ...state, generationStatus: "TERMINAL" as const }
      await this.deps.cache.set(
        key,
        JSON.stringify(terminal),
        "EX",
        RESULT_TTL_SECONDS
      )
      return terminal
    }

    const terminal: TelegramAssistanceFailureState = {
      version: 4,
      kind: "FAILURE",
      generationStatus: "TERMINAL",
      failureCategory: state.failureCategory,
      retryable: state.retryable,
      requestId: state.requestId,
      correlationId: state.correlationId,
      ...(state.assistanceRequestId
        ? { assistanceRequestId: state.assistanceRequestId }
        : {}),
      ...(state.httpStatus ? { httpStatus: state.httpStatus } : {}),
      ...(state.errorCode ? { errorCode: state.errorCode } : {}),
      notification: {
        ...this.buildNotification(
          session,
          telegramAssistanceFailureMessage(
            session.lang,
            state.failureCategory,
            session.sessionId
          )
        ),
        status: state.notification.status,
        updatedAt: state.notification.updatedAt,
      },
    }
    await this.deps.cache.set(
      key,
      JSON.stringify(terminal),
      "EX",
      RESULT_TTL_SECONDS
    )
    return terminal
  }

  private async notifyStoredResult(
    session: TelegramAssistanceJobData,
    key: string,
    state: Pick<TelegramAssistanceSuccessState, "notification">,
    message: string
  ): Promise<void> {
    if (
      state.notification.status === "DELIVERED" ||
      state.notification.status === "SUPPRESSED"
    )
      return
    const context = telegramLogContext(session)
    try {
      const delivery = await this.deps.notify({
        ...this.buildNotification(session, message),
        stateKey: key,
      })
      if (delivery.confirmed) {
        await markTelegramNotificationStatus(this.deps.cache, key, "DELIVERED")
      }
      this.logger.info("telegram.assistance.notification_pending", {
        ...context,
        notificationStatus: delivery.confirmed ? "DELIVERED" : "PENDING",
      })
    } catch (cause) {
      this.logger.error("telegram.assistance.notification_dispatch_failed", {
        ...context,
        error: logErrorMessage(cause),
        notificationStatus: "PENDING",
      })
      throw new TelegramNotificationDeliveryError(cause)
    }
  }

  private async notifyStoredFailure(
    session: TelegramAssistanceJobData,
    key: string,
    state: TelegramAssistanceFailureState
  ): Promise<void> {
    if (
      state.notification.status === "DELIVERED" ||
      state.notification.status === "SUPPRESSED"
    )
      return
    if (!(await this.deps.access.can(session, session.action))) {
      this.logger.warn("telegram.assistance.failure_not_notified", {
        ...telegramLogContext(session),
        reason: "permission_revoked",
        notificationStatus: state.notification.status,
      })
      return
    }
    await this.notifyStoredState(
      session,
      key,
      state,
      state.notification.message
    )
  }

  private async notifyStoredState(
    session: TelegramAssistanceJobData,
    key: string,
    state: TelegramAssistanceFailureState,
    message: string
  ): Promise<void> {
    try {
      const delivery = await this.deps.notify({
        ...state.notification,
        stateKey: key,
      })
      if (delivery.confirmed) {
        await markTelegramNotificationStatus(this.deps.cache, key, "DELIVERED")
      }
      this.logger.info("telegram.assistance.failure_notification_pending", {
        ...telegramLogContext(session),
        assistanceRequestId: state.assistanceRequestId,
        notificationStatus: delivery.confirmed ? "DELIVERED" : "PENDING",
      })
    } catch (cause) {
      this.logger.error("telegram.assistance.failure_notification_failed", {
        ...telegramLogContext(session),
        error: logErrorMessage(cause),
        notificationStatus: "PENDING",
      })
      throw new TelegramNotificationDeliveryError(cause)
    }
  }

  private async handleProcessingFailure(
    session: TelegramAssistanceJobData,
    error: unknown
  ): Promise<Error> {
    const normalized =
      error instanceof GloriaAssistanceError
        ? error
        : error instanceof TelegramAssistanceProcessingError
          ? error
          : new TelegramAssistanceProcessingError(logErrorMessage(error), error)
    const retryable =
      normalized instanceof GloriaAssistanceError
        ? normalized.retryable
        : error instanceof TelegramAssistanceProcessingError
          ? false
          : true
    const finalAttempt =
      !retryable || (await this.deps.isFinalAttempt(session.jobId))
    const failureCategory = this.failureCategory(normalized)
    const failureState: TelegramAssistanceFailureState = {
      version: 4,
      kind: "FAILURE",
      generationStatus: finalAttempt ? "TERMINAL" : "RETRYABLE",
      failureCategory,
      retryable,
      requestId: session.requestId,
      correlationId: session.correlationId,
      ...(normalized instanceof GloriaAssistanceError &&
      normalized.assistanceRequestId
        ? { assistanceRequestId: normalized.assistanceRequestId }
        : {}),
      ...(normalized instanceof GloriaAssistanceError && normalized.httpStatus
        ? { httpStatus: normalized.httpStatus }
        : {}),
      ...(normalized instanceof GloriaAssistanceError &&
      normalized.assistanceCode
        ? { errorCode: normalized.assistanceCode }
        : {}),
      notification: this.buildNotification(
        session,
        telegramAssistanceFailureMessage(
          session.lang,
          failureCategory,
          session.sessionId
        )
      ),
    }
    const key = this.resultKey(session)
    try {
      await this.deps.cache.set(
        key,
        JSON.stringify(failureState),
        "EX",
        RESULT_TTL_SECONDS
      )
    } catch (cacheError) {
      this.logger.error("telegram.assistance.failure_state_persist_failed", {
        ...telegramLogContext(session),
        error: logErrorMessage(cacheError),
      })
      return normalized
    }

    this.logger.error("telegram.assistance.failed", {
      ...telegramLogContext(session),
      assistanceRequestId: failureState.assistanceRequestId,
      category: failureState.failureCategory,
      errorCode: failureState.errorCode,
      httpStatus: failureState.httpStatus,
      retryable,
      notificationStatus: "PENDING",
      finalAttempt,
      error:
        normalized instanceof GloriaAssistanceError
          ? normalized.category
          : logErrorMessage(normalized),
    })
    if (finalAttempt) {
      try {
        await this.notifyStoredFailure(session, key, failureState)
      } catch (notificationError) {
        this.logger.error("telegram.assistance.failure_notification_failed", {
          ...telegramLogContext(session),
          error: logErrorMessage(notificationError),
          notificationStatus: "PENDING",
        })
      }
    } else {
      this.logger.warn("telegram.assistance.retry_scheduled", {
        ...telegramLogContext(session),
        attempt: "pending",
        maxAttempts: 3,
        errorCode: failureState.errorCode,
        retryable,
      })
    }

    if (!retryable) return new TelegramUnrecoverableError(normalized)
    return normalized
  }

  private failureCategory(
    error: GloriaAssistanceError | TelegramAssistanceProcessingError
  ): TelegramAssistanceFailureCategory {
    if (error instanceof GloriaAssistanceError) {
      if (
        error.category === "timeout" ||
        error.assistanceCode === "AI_PROVIDER_TIMEOUT"
      )
        return "timeout"
      if (
        error.category === "connection" ||
        error.assistanceCode === "AI_PROVIDER_UNAVAILABLE"
      )
        return "unavailable"
      if (
        error.assistanceCode === "INVALID_MODEL_RESPONSE" ||
        error.assistanceCode === "AI_PROVIDER_ERROR" ||
        error.category === "invalid_success_response"
      )
        return "document"
    }
    return "internal"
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
    const assistanceResponse = this.validateCachedResult(
      operation.assistanceResponse,
      operation.options.map((option) => option.id)
    )
    let promptMessage = telegramManualConceptSelectionMessage(
      session.lang,
      assistanceResponse
    )
    if (!operation.options.length) {
      promptMessage += "\n" + text.empty
    }
    const keyboard = buildPendingConceptKeyboard(operation, text)
    try {
      await this.deps.bot.sendOptions(session.chatId, promptMessage, keyboard)
      await markTelegramNotificationStatus(
        this.deps.cache,
        this.resultKey(session),
        "DELIVERED"
      )
    } catch (cause) {
      throw new TelegramNotificationDeliveryError(cause)
    }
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

  private resultKey(
    session: TelegramSession,
    prefix = RESULT_KEY_PREFIX
  ): string {
    return (
      prefix +
      ":" +
      [session.churchId, session.userId, session.sessionId]
        .map(encodeURIComponent)
        .join(":")
    )
  }

  private async removeLegacyState(
    cachedKey: string,
    currentKey: string
  ): Promise<void> {
    if (cachedKey === currentKey) return
    try {
      await this.deps.cache.del?.(cachedKey)
    } catch (error) {
      this.logger.warn("telegram.assistance.legacy_state_cleanup_failed", {
        cachedKey,
        error: logErrorMessage(error),
      })
    }
  }

  private notifyImmediate(
    session: TelegramAssistanceJobData,
    message: string
  ): Promise<void> {
    return this.deps.bot.sendTelegramMessage(session.chatId, message)
  }
}

class TelegramNotificationDeliveryError extends Error {
  override readonly cause: unknown

  constructor(cause: unknown) {
    super("Telegram notification delivery failed")
    this.name = "TelegramNotificationDeliveryError"
    this.cause = cause
  }
}

class TelegramAssistanceProcessingError extends Error {
  override readonly cause?: unknown

  constructor(message: string, cause?: unknown) {
    super(message)
    this.name = "TelegramAssistanceProcessingError"
    this.cause = cause
  }
}

class TelegramUnrecoverableError extends UnrecoverableError {
  override readonly cause: Error

  constructor(cause: Error) {
    super(cause.message)
    this.name = "UnrecoverableError"
    Object.setPrototypeOf(this, new.target.prototype)
    this.cause = cause
    Object.assign(this, {
      category: (cause as GloriaAssistanceError).category,
      retryable: false,
      erpRequestId: (cause as GloriaAssistanceError).erpRequestId,
      correlationId: (cause as GloriaAssistanceError).correlationId,
      assistanceCode: (cause as GloriaAssistanceError).assistanceCode,
      assistanceRequestId: (cause as GloriaAssistanceError).assistanceRequestId,
      httpStatus: (cause as GloriaAssistanceError).httpStatus,
    })
  }
}
