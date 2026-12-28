import { isDeepStrictEqual } from "node:util"
import { resolveTelegramMenuAction } from "../localization/TelegramLinkReply.localization"
import { isValidIncomeTimezone } from "../types/TelegramIncomeValues"
import { createHash } from "node:crypto"
import { validateTelegramIncomeReceipt } from "../services/TelegramReceiptStorage"
import {
  TelegramIncomeRegistrationError,
  type TelegramIncomeRegistration,
} from "../services/TelegramIncomeRegistration"
import type { TelegramLanguage } from "../services/TelegramLanguage.service"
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
  type GloriaAssistanceResponse,
} from "../services/GloriaAssistance.client"
import {
  TELEGRAM_ASSISTANCE_JOB,
  buildTelegramIncomeRegistration,
  buildTelegramIncomeRegistrationJobId,
  buildTelegramAssistanceJobId,
  buildTelegramLanguage,
  buildTelegramAccess,
  buildTelegramCatalogs,
  buildTelegramExpenseRegistration,
  buildTelegramPurchaseRegistration,
  isTelegramAssistanceRegistrationJob,
  isTelegramExpenseRegistrationJob,
  isTelegramPurchaseRegistrationJob,
} from "../services/TelegramFlow.factory"
import {
  TelegramPurchaseRegistrationError,
  type TelegramPurchaseRegistration,
} from "../services/TelegramPurchaseRegistration"
import {
  TelegramExpenseRegistrationError,
  type TelegramExpenseRegistration,
} from "../services/TelegramExpenseRegistration"
import type { TelegramAccess } from "../services/TelegramAccess.service"
import type { TelegramFinancialCatalogs } from "../services/chatbot/FinancialTools"
import {
  isAssistanceOperation,
  maxAssistanceImages,
  MAX_FINANCIAL_CONCEPTS,
  toAssistanceCountry,
  toAssistanceLocale,
} from "../services/AssistanceContract"
import {
  TELEGRAM_FLOWS,
  isActionAvailable,
  isComplete,
} from "../types/TelegramFlow.definition"
import { incomeSelectionOptionsAreValid } from "../services/TelegramAssistanceState"
import {
  MAX_ATTACHMENT_BYTES,
  MAX_TOTAL_ATTACHMENT_BYTES,
  type TelegramAction,
  type TelegramAssistanceJobData,
  type TelegramOption,
  type TelegramSession,
} from "../types/TelegramFlow.type"
import {
  telegramAssistanceResult,
  telegramAssistanceFailureMessage,
  telegramExpenseRegistered,
  telegramIncomeRegistered,
  telegramExpenseRegistrationFailureMessage,
  telegramFlowText,
  telegramManualConceptSelectionMessage,
  telegramPurchaseRegistered,
  telegramPurchaseRegistrationFailureMessage,
  type TelegramRegistrationFailureCategory,
} from "../localization/TelegramFlow.localization"
import {
  dispatchTelegramNotification,
  type TelegramNotificationDispatchResult,
} from "../services/TelegramNotificationDispatcher"
import {
  markTelegramNotificationStatus,
  parseTelegramAssistanceState,
  replaceTelegramAssistanceState,
  TELEGRAM_ASSISTANCE_STATE_TTL_SECONDS,
  type TelegramAssistanceCache,
  type TelegramAssistanceFailureCategory,
  type TelegramAssistanceFailureState,
  type TelegramAssistanceState,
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
  purchaseRegistration: Pick<TelegramPurchaseRegistration, "execute">
  language?: TelegramLanguage
  incomeRegistration?: Pick<TelegramIncomeRegistration, "execute">
  expenseRegistration?: Pick<TelegramExpenseRegistration, "execute">
  isActionAvailable?: (action: TelegramAction) => boolean
}

type TelegramRegistrationError =
  | TelegramIncomeRegistrationError
  | TelegramPurchaseRegistrationError
  | TelegramExpenseRegistrationError

const isRegistrationError = (
  error: unknown
): error is TelegramRegistrationError =>
  error instanceof TelegramIncomeRegistrationError ||
  error instanceof TelegramPurchaseRegistrationError ||
  error instanceof TelegramExpenseRegistrationError

const RESULT_TTL_SECONDS = TELEGRAM_ASSISTANCE_STATE_TTL_SECONDS
const RESULT_KEY_PREFIX = "telegram:assistance:state:v4"
const REGISTRATION_FAILURE_CAS_ATTEMPTS = 3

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
  private resolvedExpenseRegistration:
    Pick<TelegramExpenseRegistration, "execute"> | undefined

  constructor(deps: Partial<TelegramAssistanceDependencies> = {}) {
    this.deps = {
      language: deps.language,
      incomeRegistration: deps.incomeRegistration,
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
      notify: deps.notify ?? dispatchTelegramNotification,
      pendingOperations:
        deps.pendingOperations ?? TelegramPendingOperationService.getInstance(),
      purchaseRegistration:
        deps.purchaseRegistration ?? buildTelegramPurchaseRegistration(),
      ...(deps.expenseRegistration
        ? { expenseRegistration: deps.expenseRegistration }
        : {}),
      isActionAvailable: deps.isActionAvailable ?? isActionAvailable,
    }
  }

  private expenseRegistration(): Pick<TelegramExpenseRegistration, "execute"> {
    if (this.deps.expenseRegistration) return this.deps.expenseRegistration
    this.resolvedExpenseRegistration ??= buildTelegramExpenseRegistration()
    return this.resolvedExpenseRegistration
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
      if (isRegistrationError(error)) {
        if (
          error.retryable &&
          !(await this.deps.isFinalAttempt(session.jobId))
        ) {
          throw error
        }
        if (error.category === "technical") {
          await this.notifyImmediate(
            session,
            this.registrationFailureMessage(
              session.action,
              session.lang,
              "technical"
            )
          )
          if (session.action === "INCOME") {
            this.logger.error("telegram.assistance.income_technical_failed", {
              ...telegramLogContext(session),
              error: error.message,
              financialCommitMayExist: true,
              statePreserved: true,
            })
            throw new UnrecoverableError(error.message)
          }
          return
        }
        try {
          await this.handleRegistrationFailure(session, error)
          return
        } catch (registrationFailureError) {
          error = registrationFailureError
        }
      }
      if (error instanceof TelegramRegistrationStatePersistenceError) {
        if (!(await this.deps.isFinalAttempt(session.jobId))) {
          throw error
        }
        this.logger.error(
          "telegram.assistance.registration_state_persist_exhausted",
          {
            ...telegramLogContext(session),
            error: logErrorMessage(error.cause),
            financialCommitMayExist: true,
            recovery: "cached_extraction_remains_available",
          }
        )
        throw new UnrecoverableError(error.message)
      }
      if (error instanceof TelegramRegisteredNotificationError) {
        if (!(await this.deps.isFinalAttempt(session.jobId))) {
          throw error
        }
        this.logger.error(
          "telegram.assistance.registered_notification_retry_exhausted",
          {
            ...telegramLogContext(session),
            error: logErrorMessage(error.cause),
            registrationState: "REGISTERED",
            recovery: "notification_only",
          }
        )
        throw new UnrecoverableError(error.message)
      }
      if (error instanceof TelegramRecoveryError) {
        if (!(await this.deps.isFinalAttempt(session.jobId))) {
          throw error
        }
        this.logger.error("telegram.assistance.recovery_exhausted", {
          ...telegramLogContext(session),
          error: logErrorMessage(error.cause),
          financialCommitMayExist: true,
          statePreserved: true,
        })
        await this.notifyImmediate(
          session,
          this.registrationFailureMessage(
            session.action,
            session.lang,
            "technical"
          )
        )
        throw new UnrecoverableError("Telegram Assistance recovery failed")
      }
      if (error instanceof TelegramPostGenerationError) {
        this.logger.error("telegram.assistance.post_generation_failed", {
          ...telegramLogContext(session),
          error: logErrorMessage(error.cause),
          stateRecovery: "notification_only",
          generationRetry: false,
        })
        throw error
      }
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

    let authorized: boolean
    try {
      authorized = await access.can(session, session.action)
    } catch (cause) {
      throw new TelegramRecoveryError(cause)
    }
    if (!authorized) {
      this.logger.warn("telegram.assistance.rejected", {
        ...context,
        reason: "permission_revoked",
      })
      await this.notifyImmediate(
        session,
        session.action === "INCOME"
          ? text.incomeFailure.authorization
          : text.rejected
      )
      return
    }
    if (!isAssistanceOperation(session.action)) {
      this.logger.warn("telegram.assistance.rejected", {
        ...context,
        reason: "action_unavailable",
      })
      await this.notifyImmediate(session, text.notAvailable)
      return
    }
    if (!(this.deps.isActionAvailable ?? isActionAvailable)(session.action)) {
      this.logger.warn("telegram.assistance.rejected", {
        ...context,
        reason: "action_unavailable",
      })
      await this.notifyImmediate(session, text.notAvailable)
      return
    }
    let incomeTimezone: string | undefined
    const manualContinuationType = this.manualContinuationType(session.jobId)
    if (manualContinuationType && manualContinuationType !== session.action) {
      throw new TelegramAssistanceProcessingError(
        `Manual ${manualContinuationType.toLowerCase()} continuation does not match ${session.action}`
      )
    }
    const manualContinuation = manualContinuationType !== undefined
    if (session.action === "INCOME") {
      const expected = manualContinuation
        ? buildTelegramIncomeRegistrationJobId(session.sessionId)
        : buildTelegramAssistanceJobId(session.sessionId)
      if (
        session.jobId !== expected ||
        session.correlationId !== session.sessionId ||
        !session.sessionId.trim() ||
        session.data.costCenterId !== undefined ||
        session.ready !== true ||
        session.data.description?.startsWith("/") ||
        resolveTelegramMenuAction(session.data.description!, session.lang) ||
        session.data.description !== session.data.description?.trim() ||
        (!manualContinuation && session.data.financialConceptId !== undefined)
      )
        throw new TelegramAssistanceProcessingError(
          "Invalid income job identity"
        )
      const locale = await (
        this.deps.language ?? buildTelegramLanguage()
      ).resolve(session)
      if (
        !locale ||
        locale.country !== session.country ||
        !toAssistanceCountry(locale.country) ||
        !toAssistanceLocale(session.lang, locale.country)
      ) {
        await this.notifyImmediate(session, text.unsupportedRegion)
        return
      }
      if (!isValidIncomeTimezone(locale.timezone)) {
        this.logger.warn("telegram.assistance.income_timezone_invalid", {
          ...context,
          timezone: locale.timezone,
        })
        await this.notifyImmediate(session, text.incomeTimezoneInvalid)
        return
      }
      incomeTimezone = locale.timezone
    }
    const registrationJob =
      manualContinuation || isTelegramAssistanceRegistrationJob(session.jobId)

    let existing: TelegramPendingOperation | undefined
    try {
      existing = await this.deps.pendingOperations.get(session.sessionId)
    } catch (cause) {
      throw new TelegramRecoveryError(cause)
    }
    const existingBelongsToSession =
      existing &&
      existing.churchId === session.churchId &&
      existing.userId === session.userId &&
      existing.chatId === session.chatId &&
      existing.telegramUserId === session.telegramUserId
        ? existing
        : undefined
    const existingResponseType =
      existingBelongsToSession?.assistanceResponse?.operationType
    if (
      existingBelongsToSession &&
      (existingBelongsToSession.operationType !== session.action ||
        existingResponseType !== existingBelongsToSession.operationType)
    ) {
      throw new TelegramAssistanceProcessingError(
        "Pending operation type does not match session action"
      )
    }

    if (session.action === "INCOME" && existing) {
      if (
        !existingBelongsToSession ||
        existing.sessionId !== session.sessionId ||
        existing.operationType !== "INCOME" ||
        existing.country !== session.country ||
        existing.memberId !== session.memberId ||
        "costCenterId" in existing ||
        incomeSessionKey(existing) !== incomeSessionKey(session.data)
      )
        throw new TelegramAssistanceProcessingError(
          "Inconsistent pending income"
        )
      if (existing.status === "CANCELLED") return
    }
    // Keep the validated result temporarily so notification delivery can be
    // retried without invoking Assistance again.
    const key = this.resultKey(session)
    let cached: string | null
    try {
      cached = await cache.get(key)
    } catch (cause) {
      throw new TelegramRecoveryError(cause)
    }
    if (cached) {
      this.logger.info("telegram.assistance.cache_hit", context)
      const state = this.parseCachedState(cached)
      if (!state) {
        throw new TelegramRecoveryError(
          new Error("Cached Gloria Assistance result is invalid")
        )
      }
      this.assertNotificationIdentity(session, state)
      this.logger.info("telegram.assistance.state_loaded", {
        ...context,
        state: state.kind,
        notificationStatus: state.notification.status,
      })
      if (state.kind === "FAILURE") {
        await this.notifyStoredNotification(session, key, state)
        return
      } else {
        if (
          session.action === "INCOME" &&
          (state.incomeSessionKey !== incomeSessionKey(session.data) ||
            !state.financialConcepts.length ||
            state.financialConcepts.length > MAX_FINANCIAL_CONCEPTS)
        )
          throw new TelegramRecoveryError(
            new Error("Invalid cached income session")
          )
        let result: GloriaAssistanceResponse
        try {
          result = this.validateCachedResult(
            state.result,
            session.action,
            state.financialConcepts.map(
              (concept) => concept.financialConceptId
            ),
            session.data.incomeMode
          )
        } catch (cause) {
          throw new TelegramRecoveryError(cause)
        }
        if (
          state.pendingOperation &&
          state.pendingOperation.operationType !== session.action
        ) {
          throw new TelegramRecoveryError(
            new Error(
              "Cached pending operation type does not match session action"
            )
          )
        }
        const concepts = state.financialConcepts
        if (session.action === "INCOME" && !state.registration) {
          const pending = state.pendingOperation
          if (
            Boolean(pending) !==
              this.isManualConceptSelectionRequired(result) ||
            (pending &&
              (!isDeepStrictEqual(pending.assistanceResponse, result) ||
                incomeSessionKey(pending) !== state.incomeSessionKey)) ||
            (existing &&
              (!pending ||
                !isDeepStrictEqual(existing.assistanceResponse, result)))
          ) {
            throw new TelegramRecoveryError(
              new Error("Inconsistent cached income selection")
            )
          }
        }
        const currentState: TelegramAssistanceSuccessState = {
          ...state,
          result,
          financialConcepts: concepts,
        }
        this.logger.info("telegram.assistance.cached_result_validated", {
          ...context,
          assistanceRequestId: result.requestId,
          notificationStatus: state.notification.status,
        })
        if (state.registration) {
          await this.notifyStoredNotification(session, key, currentState)
          return
        }
        if (
          existingBelongsToSession?.status === "RESOLVED" &&
          !registrationJob
        ) {
          this.logger.info("telegram.assistance.historical_job_ignored", {
            ...context,
            reason: "resolved_selection_before_registration_activation",
          })
          return
        }
        if (
          session.action === "INCOME" &&
          (manualContinuation ||
            existingBelongsToSession?.status === "RESOLVED")
        ) {
          if (!manualContinuation) return
          const evidence = this.validateResolvedIncomeSelection(
            session,
            result,
            currentState,
            existingBelongsToSession
          )
          this.assertManualContinuation(session, evidence)
          await this.registerResolvedOperation(
            session,
            key,
            currentState,
            incomeTimezone,
            evidence
          )
          return
        }
        if (manualContinuation) {
          this.assertManualContinuation(session, existingBelongsToSession)
          await this.registerResolvedOperation(
            session,
            key,
            currentState,
            incomeTimezone,
            existingBelongsToSession || undefined
          )
          return
        }
        if (
          existingBelongsToSession?.status === "RESOLVED" &&
          registrationJob
        ) {
          await this.registerResolvedOperation(
            session,
            key,
            currentState,
            incomeTimezone,
            existingBelongsToSession
          )
          return
        }
        if (
          result.status === "VALID" &&
          result.financialConcept.status === "MATCHED" &&
          registrationJob
        ) {
          await this.registerResolvedOperation(
            session,
            key,
            currentState,
            incomeTimezone
          )
          return
        }
        await this.notifyStoredNotification(session, key, currentState)
        return
      }
    }

    if (!registrationJob) {
      this.logger.info("telegram.assistance.historical_job_ignored", {
        ...context,
        reason: "registration_not_authorized_for_job",
      })
      return
    }

    if (existingBelongsToSession?.status === "CANCELLED") {
      if (manualContinuation) {
        throw new TelegramAssistanceProcessingError(
          `Manual ${this.operationLabel(session.action)} registration was cancelled`
        )
      }
      this.logger.info("telegram.assistance.pending_already_handled", {
        ...context,
        status: existingBelongsToSession.status,
      })
      return
    }
    if (
      existingBelongsToSession?.status === "PENDING" &&
      existingBelongsToSession.expiresAt > Date.now()
    ) {
      this.logger.info("telegram.assistance.pending_prompt_exists", context)
      return
    }

    // A resolved manual selection must always reuse the cached Assistance
    // response. It is never allowed to invoke Assistance again.
    if (manualContinuation || existingBelongsToSession?.status === "RESOLVED") {
      throw new TelegramAssistanceProcessingError(
        `Manual ${this.operationLabel(session.action)} registration data expired`
      )
    }

    if (!(await this.selectionsAreActive(session))) {
      await this.notifyImmediate(
        session,
        session.action === "INCOME" ? text.incomeFailure.catalog : text.rejected
      )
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
      await this.notifyImmediate(
        session,
        session.action === "INCOME"
          ? text.incomeFailure.catalog
          : session.action === "EXPENSE"
            ? text.noConceptsExpense
            : text.noConcepts
      )
      return
    }
    if (
      financialConcepts.length > MAX_FINANCIAL_CONCEPTS ||
      (session.action === "INCOME" &&
        new Set(financialConcepts.map((c) => c.financialConceptId)).size !==
          financialConcepts.length)
    ) {
      this.logger.warn("telegram.assistance.rejected", {
        ...context,
        reason: "too_many_concepts",
        count: financialConcepts.length,
      })
      await this.notifyImmediate(
        session,
        session.action === "INCOME" ? text.incomeFailure.catalog : text.rejected
      )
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
    const operationType = session.action
    const maxImages = maxAssistanceImages(operationType)
    const cash =
      operationType === "INCOME" && session.data.incomeMode === "CASH"
    const invalidAttachmentCount = cash
      ? session.data.attachments.length !== 0
      : session.data.attachments.length === 0 ||
        session.data.attachments.length > maxImages ||
        (operationType === "EXPENSE" &&
          session.data.attachments.length !== maxImages)
    if (invalidAttachmentCount) {
      this.logger.warn("telegram.assistance.rejected", {
        ...context,
        reason:
          session.data.attachments.length > maxImages
            ? "too_many_attachments"
            : "invalid_attachment_count",
        count: session.data.attachments.length,
      })
      await this.notifyImmediate(session, text.rejected)
      return
    }

    const images: string[] = []
    let totalBytes = 0
    for (const file of session.data.attachments) {
      const { data, mimeType } = await bot.downloadFile(file)
      const bytes = Buffer.from(data, "base64")
      if (operationType === "INCOME") {
        try {
          if (
            mimeType !== file.mimeType ||
            bytes.length > MAX_ATTACHMENT_BYTES ||
            bytes.toString("base64") !== data
          )
            throw new Error("Invalid income receipt")
          await validateTelegramIncomeReceipt(bytes, file.mimeType)
        } catch {
          await this.notifyImmediate(session, text.incomeFailure.document)
          return
        }
      }
      totalBytes += bytes.byteLength
      if (
        images.length + 1 > maxImages ||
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
    if (!cash && !images.length) {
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
        operationType,
        lang,
        country,
        description,
        financialConcepts,
        images,
      }
    )
    const result = this.validateCachedResult(
      generatedResult,
      operationType,
      financialConcepts.map((concept) => concept.financialConceptId),
      session.data.incomeMode
    )
    const durationMs = Date.now() - startedAt
    this.logger.info("telegram.assistance.generated", {
      ...context,
      assistanceRequestId: result.requestId,
      status: result.status,
      ...(result.operationType === "PURCHASE"
        ? {
            currency: result.purchase?.currency ?? null,
            total: result.purchase?.total ?? null,
            items: result.purchase?.items.length ?? 0,
          }
        : result.operationType === "INCOME"
          ? { incomeMode: session.data.incomeMode }
          : {
              currency: result.expense?.currency ?? null,
              amount: result.expense?.amount ?? null,
            }),
      issues: result.issues.length,
      financialConceptStatus:
        result.financialConcept?.status ?? "NOT_EVALUATED",
      financialConceptId: result.financialConcept?.financialConceptId ?? null,
      durationMs,
    })
    const manualConceptSelectionRequired =
      this.isManualConceptSelectionRequired(result)
    const pendingOperation = manualConceptSelectionRequired
      ? this.buildPendingConceptOperation(session, result, conceptOptions)
      : undefined
    const state: TelegramAssistanceSuccessState = {
      version: 4,
      kind: "SUCCESS",
      result,
      financialConcepts,
      ...(operationType === "INCOME"
        ? { incomeSessionKey: incomeSessionKey(session.data) }
        : {}),
      ...(pendingOperation ? { pendingOperation } : {}),
      notification: {
        ...this.buildNotification(
          session,
          manualConceptSelectionRequired
            ? this.manualConceptPromptMessage(session, result, text)
            : this.resultMessage(session, result, financialConcepts),
          manualConceptSelectionRequired ? "MANUAL_CONCEPT_PROMPT" : "MESSAGE",
          result.requestId
        ),
      },
    }
    try {
      if (operationType === "INCOME") {
        const saved = await cache.set(
          key,
          JSON.stringify(state),
          "EX",
          RESULT_TTL_SECONDS,
          "NX"
        )
        if (!saved)
          throw new TelegramRecoveryError(new Error("Concurrent income result"))
      } else
        await cache.set(key, JSON.stringify(state), "EX", RESULT_TTL_SECONDS)
    } catch (cause) {
      if (cause instanceof TelegramRecoveryError) throw cause
      this.logger.error("telegram.assistance.success_state_persist_failed", {
        ...context,
        error: logErrorMessage(cause),
        statePersisted: false,
        generationRetry: false,
      })
      throw new TelegramPostGenerationError(cause)
    }
    this.logger.debug("telegram.assistance.result_cached", {
      ...context,
      status: result.status,
    })

    if (
      registrationJob &&
      result.status === "VALID" &&
      result.financialConcept.status === "MATCHED"
    ) {
      await this.registerResolvedOperation(session, key, state, incomeTimezone)
      return
    }
    await this.notifyStoredNotification(session, key, state)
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

  private async registerResolvedOperation(
    session: TelegramAssistanceJobData,
    key: string,
    state: TelegramAssistanceSuccessState,
    incomeTimezone: string | undefined,
    pending?: TelegramPendingOperation
  ): Promise<void> {
    const selectedFinancialConceptId =
      pending?.selectedFinancialConcept?.id ?? session.data.financialConceptId
    const input = {
      churchId: session.churchId,
      userId: session.userId,
      chatId: session.chatId,
      telegramUserId: session.telegramUserId,
      ...(session.memberId ? { memberId: session.memberId } : {}),
      sessionId: session.sessionId,
      description: pending?.description ?? session.data.description ?? "",

      availabilityAccountId:
        pending?.availabilityAccountId ??
        session.data.availabilityAccountId ??
        "",
      attachments: pending?.attachments ?? session.data.attachments,
      requestedFinancialConcepts: state.financialConcepts,
      ...(selectedFinancialConceptId ? { selectedFinancialConceptId } : {}),
    }
    let confirmationMessage: string
    if (session.action === "PURCHASE") {
      if (state.result.operationType !== "PURCHASE") {
        throw new TelegramAssistanceProcessingError(
          "Only purchase responses can be registered for PURCHASE"
        )
      }
      const result = await this.deps.purchaseRegistration.execute({
        ...input,
        costCenterId:
          pending && pending.operationType !== "INCOME"
            ? pending.costCenterId
            : session.data.costCenterId!,
        action: "PURCHASE",
        response: state.result,
      })
      confirmationMessage = telegramPurchaseRegistered(session.lang, {
        purchaseDate: state.result.purchase?.purchaseDate ?? "",
        total: state.result.purchase?.total ?? "",
        currencySymbol: result.currencySymbol,
        financialConceptName: result.financialConceptName,
        costCenterName: result.costCenterName,
        availabilityAccountName: result.availabilityAccountName,
      })
    } else if (session.action === "EXPENSE") {
      if (state.result.operationType !== "EXPENSE") {
        throw new TelegramAssistanceProcessingError(
          "Only expense responses can be registered for EXPENSE"
        )
      }
      const result = await this.expenseRegistration().execute({
        ...input,
        costCenterId:
          pending && pending.operationType !== "INCOME"
            ? pending.costCenterId
            : session.data.costCenterId!,
        action: "EXPENSE",
        response: state.result,
      })
      confirmationMessage = telegramExpenseRegistered(session.lang, {
        expenseDate: state.result.expense?.date ?? "",
        amount: state.result.expense?.amount ?? "",
        currencySymbol: result.currencySymbol,
        financialConceptName: result.financialConceptName,
        costCenterName: result.costCenterName,
        availabilityAccountName: result.availabilityAccountName,
      })
    } else if (
      session.action === "INCOME" &&
      state.result.operationType === "INCOME" &&
      session.data.incomeMode &&
      incomeTimezone
    ) {
      const registration =
        this.deps.incomeRegistration ?? buildTelegramIncomeRegistration()
      const result = await registration.execute({
        ...input,
        action: "INCOME",
        incomeMode: session.data.incomeMode,
        timezone: incomeTimezone,
        ...(session.data.incomeMode === "CASH"
          ? {
              receivedAmount: session.data.receivedAmount,
              receivedDate: session.data.receivedDate,
            }
          : {}),
        response: state.result,
      })
      confirmationMessage = telegramIncomeRegistered(
        session.lang,
        result.financialRecord
      )
    } else
      throw new TelegramAssistanceProcessingError(
        "Invalid registration operation"
      )

    const { pendingOperation: _pendingOperation, ...stateWithoutPending } =
      state
    const registeredState: TelegramAssistanceSuccessState = {
      ...stateWithoutPending,
      registration: {
        status: "REGISTERED",
        updatedAt: Date.now(),
      },
      notification: this.buildNotification(
        session,
        confirmationMessage,
        "MESSAGE",
        `${state.result.requestId}:registered`
      ),
    }
    if (session.action === "INCOME") {
      try {
        const raw = await this.readRegistrationState(key)
        const latest = this.validateRegistrationState(session, raw)
        if (latest.registration?.status === "REGISTERED") {
          await this.notifyStoredNotification(session, key, latest)
          return
        }
        if (
          !this.isSameRegistrationContext(state, latest) ||
          !(await replaceTelegramAssistanceState(
            this.deps.cache,
            key,
            raw,
            registeredState
          ))
        )
          throw new Error("Income state changed after commit")
      } catch (cause) {
        if (cause instanceof TelegramRegisteredNotificationError) throw cause
        throw new TelegramRegistrationStatePersistenceError(cause)
      }
    } else await this.persistSuccessState(key, registeredState)
    await this.notifyStoredNotification(session, key, registeredState)
  }

  private validateResolvedIncomeSelection(
    session: TelegramAssistanceJobData,
    result: GloriaAssistanceResponse,
    state: TelegramAssistanceSuccessState,
    existing: TelegramPendingOperation | undefined
  ): TelegramPendingOperation {
    const evidence = state.pendingOperation
    if (
      !evidence ||
      evidence.operationType !== "INCOME" ||
      evidence.status !== "RESOLVED" ||
      !evidence.selectedFinancialConcept ||
      !this.isManualConceptSelectionRequired(result)
    ) {
      throw new TelegramAssistanceProcessingError(
        "Invalid or expired income selection"
      )
    }
    const selectedId = evidence.selectedFinancialConcept.id
    if (
      evidence.sessionId !== session.sessionId ||
      evidence.requestId !== result.requestId ||
      evidence.requestId !== session.requestId ||
      evidence.churchId !== session.churchId ||
      evidence.userId !== session.userId ||
      evidence.chatId !== session.chatId ||
      evidence.telegramUserId !== session.telegramUserId ||
      (evidence.memberId ?? undefined) !== (session.memberId ?? undefined) ||
      evidence.country !== session.country ||
      evidence.incomeMode !== session.data.incomeMode ||
      evidence.revision !== session.revision ||
      evidence.selectedFinancialConcept.id !==
        session.data.financialConceptId ||
      !evidence.options.some((option) => option.id === selectedId) ||
      !state.financialConcepts.some(
        (concept) => concept.financialConceptId === selectedId
      ) ||
      !incomeSelectionOptionsAreValid(
        evidence.options,
        session.options,
        selectedId
      ) ||
      !isDeepStrictEqual(
        evidence.options.map((option) => option.id),
        state.financialConcepts.map((concept) => concept.financialConceptId)
      )
    ) {
      throw new TelegramAssistanceProcessingError(
        "Invalid or expired income selection"
      )
    }
    if (existing) {
      if (
        existing.sessionId !== evidence.sessionId ||
        existing.requestId !== evidence.requestId ||
        existing.operationType !== "INCOME" ||
        existing.churchId !== evidence.churchId ||
        existing.userId !== evidence.userId ||
        existing.chatId !== evidence.chatId ||
        existing.telegramUserId !== evidence.telegramUserId ||
        (existing.memberId ?? undefined) !== (evidence.memberId ?? undefined) ||
        existing.status !== "RESOLVED" ||
        existing.country !== evidence.country ||
        existing.incomeMode !== evidence.incomeMode ||
        existing.revision !== evidence.revision ||
        existing.selectedFinancialConcept?.id !== selectedId ||
        incomeSessionKey(existing) !== incomeSessionKey(evidence) ||
        !isDeepStrictEqual(
          existing.assistanceResponse,
          evidence.assistanceResponse
        )
      ) {
        throw new TelegramAssistanceProcessingError(
          "Invalid or expired income selection"
        )
      }
    }
    return evidence
  }

  private assertManualContinuation(
    session: TelegramAssistanceJobData,
    pending: TelegramPendingOperation | undefined
  ): void {
    const selectedId = session.data.financialConceptId
    if (!selectedId) {
      throw new TelegramAssistanceProcessingError(
        `Manual ${this.operationLabel(session.action)} concept selection is missing`
      )
    }
    if (!pending) return
    if (
      pending.status !== "RESOLVED" ||
      pending.sessionId !== session.sessionId ||
      pending.operationType !== session.action ||
      pending.assistanceResponse.operationType !== pending.operationType ||
      pending.churchId !== session.churchId ||
      pending.userId !== session.userId ||
      pending.chatId !== session.chatId ||
      pending.telegramUserId !== session.telegramUserId ||
      (pending.memberId ?? undefined) !== (session.memberId ?? undefined) ||
      pending.selectedFinancialConcept?.id !== selectedId ||
      !pending.options.some((option) => option.id === selectedId)
    ) {
      throw new TelegramAssistanceProcessingError(
        `Manual ${this.operationLabel(session.action)} continuation identity is invalid`
      )
    }
  }

  private async handleRegistrationFailure(
    session: TelegramAssistanceJobData,
    error: TelegramRegistrationError
  ): Promise<void> {
    const key = this.resultKey(session)
    let raw = await this.readRegistrationState(key)
    let state = this.validateRegistrationState(session, raw)

    for (
      let attempt = 0;
      attempt < REGISTRATION_FAILURE_CAS_ATTEMPTS;
      attempt++
    ) {
      if (state.registration?.status === "REGISTERED") {
        this.logger.info("telegram.assistance.registration_already_confirmed", {
          ...telegramLogContext(session),
          registrationState: "REGISTERED",
          failureCategory: error.category,
        })
        await this.notifyStoredNotification(session, key, state)
        return
      }
      if (state.registration?.status === "FAILED") {
        this.logger.info("telegram.assistance.registration_already_failed", {
          ...telegramLogContext(session),
          registrationState: "FAILED",
          failureCategory: state.registration.category,
        })
        await this.notifyStoredNotification(session, key, state)
        return
      }

      const failedState = this.buildRegistrationFailureState(
        session,
        state,
        error
      )
      let persisted: boolean
      try {
        persisted = await replaceTelegramAssistanceState(
          this.deps.cache,
          key,
          raw,
          failedState
        )
      } catch (cause) {
        throw new TelegramRegistrationStatePersistenceError(cause)
      }
      if (persisted) {
        await this.notifyStoredNotification(session, key, failedState)
        return
      }

      const latestRaw = await this.readRegistrationState(key)
      const latestState = this.validateRegistrationState(session, latestRaw)
      if (
        latestState.registration?.status !== "REGISTERED" &&
        latestState.registration?.status !== "FAILED" &&
        !this.isSameRegistrationContext(state, latestState)
      ) {
        throw new TelegramRecoveryError(
          new Error(
            "Telegram Assistance registration state changed during failure recovery"
          )
        )
      }
      raw = latestRaw
      state = latestState
      if (attempt + 1 >= REGISTRATION_FAILURE_CAS_ATTEMPTS) break
    }

    if (
      state.registration?.status === "REGISTERED" ||
      state.registration?.status === "FAILED"
    ) {
      this.logger.info(
        state.registration.status === "REGISTERED"
          ? "telegram.assistance.registration_already_confirmed"
          : "telegram.assistance.registration_already_failed",
        {
          ...telegramLogContext(session),
          registrationState: state.registration.status,
          failureCategory: state.registration.category ?? error.category,
        }
      )
      await this.notifyStoredNotification(session, key, state)
      return
    }

    throw new TelegramRecoveryError(
      new Error("Telegram Assistance registration failure CAS was exhausted")
    )
  }

  private async readRegistrationState(key: string): Promise<string> {
    let raw: string | null
    try {
      raw = await this.deps.cache.get(key)
    } catch (cause) {
      throw new TelegramRecoveryError(cause)
    }
    if (!raw) {
      throw new TelegramRecoveryError(
        new Error("Telegram Assistance registration state is missing")
      )
    }
    return raw
  }

  private validateRegistrationState(
    session: TelegramAssistanceJobData,
    raw: string
  ): TelegramAssistanceSuccessState {
    const state = this.parseCachedState(raw)
    if (!state || state.kind !== "SUCCESS") {
      throw new TelegramRecoveryError(
        new Error("Telegram Assistance registration state is invalid")
      )
    }
    if (!isAssistanceOperation(session.action)) {
      throw new TelegramRecoveryError(
        new Error("Telegram Assistance registration operation is invalid")
      )
    }
    try {
      this.assertNotificationIdentity(session, state)
      return {
        ...state,
        result: this.validateCachedResult(
          state.result,
          session.action,
          state.financialConcepts.map((concept) => concept.financialConceptId),
          session.data.incomeMode
        ),
      }
    } catch (cause) {
      throw new TelegramRecoveryError(cause)
    }
  }

  private buildRegistrationFailureState(
    session: TelegramAssistanceJobData,
    state: TelegramAssistanceSuccessState,
    error: TelegramRegistrationError
  ): TelegramAssistanceSuccessState {
    const { pendingOperation: _pendingOperation, ...stateWithoutPending } =
      state
    return {
      ...stateWithoutPending,
      registration: {
        status: "FAILED",
        category: error.category,
        updatedAt: Date.now(),
      },
      notification: this.buildNotification(
        session,
        this.registrationFailureMessage(
          session.action,
          session.lang,
          error.category
        ),
        "MESSAGE",
        `${state.result.requestId}:registration-failed`
      ),
    }
  }

  private isSameRegistrationContext(
    previous: TelegramAssistanceSuccessState,
    current: TelegramAssistanceSuccessState
  ): boolean {
    if (previous.registration || current.registration) return false
    const { notification: previousNotification, ...previousState } = previous
    const { notification: currentNotification, ...currentState } = current
    const {
      status: _previousStatus,
      updatedAt: _previousUpdatedAt,
      ...previousStableNotification
    } = previousNotification
    const {
      status: _currentStatus,
      updatedAt: _currentUpdatedAt,
      ...currentStableNotification
    } = currentNotification
    return (
      JSON.stringify({
        ...previousState,
        notification: previousStableNotification,
      }) ===
      JSON.stringify({
        ...currentState,
        notification: currentStableNotification,
      })
    )
  }

  private async persistSuccessState(
    key: string,
    state: TelegramAssistanceSuccessState
  ): Promise<void> {
    try {
      await this.deps.cache.set(
        key,
        JSON.stringify(state),
        "EX",
        RESULT_TTL_SECONDS
      )
    } catch (cause) {
      throw new TelegramRegistrationStatePersistenceError(cause)
    }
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
    operationType: TelegramAction,
    financialConceptIds: readonly string[],
    mode?: "BANK" | "CASH"
  ): GloriaAssistanceResponse {
    if (operationType === "INCOME") {
      if (!mode) throw new Error("Missing income mode")
      return validateGloriaAssistanceResponse(
        result,
        operationType,
        financialConceptIds,
        mode
      )
    }
    if (operationType === "PURCHASE") {
      return validateGloriaAssistanceResponse(
        result,
        "PURCHASE",
        financialConceptIds
      )
    }
    return validateGloriaAssistanceResponse(
      result,
      "EXPENSE",
      financialConceptIds
    )
  }

  private buildNotification(
    session: TelegramAssistanceJobData,
    message: string,
    deliveryType: "MESSAGE" | "MANUAL_CONCEPT_PROMPT" = "MESSAGE",
    deliveryId = session.requestId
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
      deliveryId,
      lang: session.lang,
      deliveryType,
      message,
    }
  }

  private async notifyStoredNotification(
    session: TelegramAssistanceJobData,
    key: string,
    state: Pick<TelegramAssistanceState, "notification"> & {
      registration?: TelegramAssistanceSuccessState["registration"]
    }
  ): Promise<void> {
    if (
      state.notification.status === "DELIVERED" ||
      state.notification.status === "SUPPRESSED"
    )
      return
    const context = telegramLogContext(session)
    try {
      const delivery = await this.deps.notify({
        ...state.notification,
        stateKey: key,
      })
      if (delivery.confirmed) {
        const markedDelivered = await markTelegramNotificationStatus(
          this.deps.cache,
          key,
          "DELIVERED",
          state.notification.deliveryId
        )
        if (!markedDelivered) {
          throw new Error(
            "Telegram Assistance notification state could not be updated"
          )
        }
      }
      this.logger.info("telegram.assistance.notification_dispatched", {
        ...context,
        notificationStatus: delivery.confirmed ? "DELIVERED" : "PENDING",
        queued: delivery.queued,
      })
    } catch (cause) {
      this.logger.error("telegram.assistance.notification_dispatch_failed", {
        ...context,
        error: logErrorMessage(cause),
        notificationStatus: "PENDING",
      })
      if (state.registration?.status === "REGISTERED") {
        throw new TelegramRegisteredNotificationError(cause)
      }
      throw new TelegramPostGenerationError(cause)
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
    if (retryable && !finalAttempt) {
      this.logger.warn("telegram.assistance.retry_scheduled", {
        ...telegramLogContext(session),
        attempt: "pending",
        maxAttempts: 3,
        errorCode:
          normalized instanceof GloriaAssistanceError
            ? normalized.assistanceCode
            : undefined,
        retryable,
        persisted: false,
      })
      return normalized
    }

    const failureCategory = this.failureCategory(normalized)
    const failureState: TelegramAssistanceFailureState = {
      version: 4,
      kind: "FAILURE",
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
          session.sessionId,
          session.action
        )
      ),
    }
    const key = this.resultKey(session)
    let persisted: string | null
    try {
      persisted = await this.deps.cache.set(
        key,
        JSON.stringify(failureState),
        "EX",
        RESULT_TTL_SECONDS,
        "NX"
      )
    } catch (cacheError) {
      this.logger.error("telegram.assistance.failure_state_persist_failed", {
        ...telegramLogContext(session),
        error: logErrorMessage(cacheError),
        statePersisted: false,
        notificationRecovery: "unavailable",
        recoveryGuaranteed: false,
        originalRetryable: retryable,
        originalErrorCode:
          normalized instanceof GloriaAssistanceError
            ? normalized.assistanceCode
            : undefined,
      })
      return new TelegramUnrecoverableError(normalized)
    }

    if (persisted !== "OK") {
      this.logger.warn("telegram.assistance.failure_state_preserved", {
        ...telegramLogContext(session),
        category: failureCategory,
        retryable,
        errorCode:
          normalized instanceof GloriaAssistanceError
            ? normalized.assistanceCode
            : undefined,
        notificationSent: false,
      })
      return new TelegramUnrecoverableError(normalized)
    }

    this.logger.error("telegram.assistance.failed", {
      ...telegramLogContext(session),
      assistanceRequestId: failureState.assistanceRequestId,
      category: failureState.failureCategory,
      errorCode: failureState.errorCode,
      httpStatus: failureState.httpStatus,
      retryable,
      notificationStatus: "PENDING",
      finalAttempt: true,
      error:
        normalized instanceof GloriaAssistanceError
          ? normalized.category
          : logErrorMessage(normalized),
    })
    try {
      await this.notifyStoredNotification(session, key, failureState)
    } catch (notificationError) {
      this.logger.error("telegram.assistance.failure_notification_failed", {
        ...telegramLogContext(session),
        error: logErrorMessage(notificationError),
        notificationStatus: "PENDING",
      })
    }

    return new TelegramUnrecoverableError(normalized)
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

  private buildPendingConceptOperation(
    session: TelegramSession,
    result: GloriaAssistanceResponse,
    options: TelegramOption[]
  ): TelegramPendingOperation {
    const now = Date.now()
    const base = {
      sessionId: session.sessionId,
      requestId: result.requestId,
      churchId: session.churchId,
      userId: session.userId,
      chatId: session.chatId,
      telegramUserId: session.telegramUserId,
      memberId: session.memberId,

      availabilityAccountId: session.data.availabilityAccountId!,
      description: session.data.description!.trim(),
      attachments: session.data.attachments,
      options,
      status: "PENDING" as const,
      revision: 0,
      page: 0,
      createdAt: now,
      expiresAt: now + RESULT_TTL_SECONDS * 1000,
    }
    if (result.operationType === "INCOME" && session.action === "INCOME") {
      const income = {
        ...base,
        operationType: "INCOME" as const,
        country: session.country,
      }
      if (session.data.incomeMode === "CASH" && !("income" in result))
        return {
          ...income,
          incomeMode: "CASH",
          receivedAmount: session.data.receivedAmount!,
          receivedDate: session.data.receivedDate!,
          assistanceResponse: result,
        }
      if (session.data.incomeMode === "BANK" && result.income)
        return {
          ...income,
          incomeMode: "BANK",
          assistanceResponse: { ...result, income: result.income },
        }
      throw new TelegramAssistanceProcessingError("Income mode mismatch")
    }
    if (result.operationType === "PURCHASE") {
      if (session.action !== "PURCHASE") {
        throw new TelegramAssistanceProcessingError(
          "Purchase response does not match session action"
        )
      }
      return {
        ...base,
        costCenterId: session.data.costCenterId!,
        operationType: "PURCHASE",
        assistanceResponse: result,
      }
    }
    if (result.operationType !== "EXPENSE" || session.action !== "EXPENSE") {
      throw new TelegramAssistanceProcessingError(
        "Expense response does not match session action"
      )
    }
    return {
      ...base,
      costCenterId: session.data.costCenterId!,
      operationType: "EXPENSE",
      assistanceResponse: result,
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
    if (result.operationType === "INCOME") {
      const text = telegramFlowText(session.lang)
      return result.status === "VALID"
        ? text.incomeComplete
        : text.incomeFailure.document
    }
    const concept = result.financialConcept
    const name = concept?.financialConceptId
      ? financialConcepts.find(
          (item) => item.financialConceptId === concept.financialConceptId
        )?.name
      : undefined
    return telegramAssistanceResult(session.lang, {
      ...result,
      financialConcept: { ...concept, name },
    })
  }

  private manualConceptPromptMessage(
    session: TelegramAssistanceJobData,
    result: GloriaAssistanceResponse,
    text: ReturnType<typeof telegramFlowText>
  ): string {
    let message = telegramManualConceptSelectionMessage(session.lang, result)
    if (result.operationType === "PURCHASE" && !result.purchase?.items.length) {
      message += "\n" + text.empty
    }
    return message
  }

  private manualContinuationType(jobId: string): TelegramAction | undefined {
    if (jobId.startsWith(buildTelegramIncomeRegistrationJobId("")))
      return "INCOME"
    if (isTelegramPurchaseRegistrationJob(jobId)) return "PURCHASE"
    if (isTelegramExpenseRegistrationJob(jobId)) return "EXPENSE"
    return undefined
  }

  private operationLabel(action: TelegramAction): string {
    return action.toLowerCase()
  }

  private registrationFailureMessage(
    action: TelegramAction,
    lang: string,
    category: TelegramRegistrationFailureCategory
  ): string {
    if (action === "INCOME")
      return telegramFlowText(lang).incomeFailure[category]
    return action === "EXPENSE"
      ? telegramExpenseRegistrationFailureMessage(lang, category)
      : telegramPurchaseRegistrationFailureMessage(lang, category)
  }

  private assertNotificationIdentity(
    session: TelegramAssistanceJobData,
    state: Pick<TelegramAssistanceState, "notification">
  ): void {
    const notification = state.notification
    if (
      notification.action !== session.action ||
      notification.sessionId !== session.sessionId ||
      notification.churchId !== session.churchId ||
      notification.userId !== session.userId ||
      notification.chatId !== session.chatId ||
      notification.telegramUserId !== session.telegramUserId ||
      (notification.memberId ?? undefined) !== (session.memberId ?? undefined)
    ) {
      throw new TelegramRecoveryError(
        new Error(
          "Cached Telegram notification identity does not match session"
        )
      )
    }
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
      if (
        !options.some(
          (option) =>
            option.id === selected &&
            (session.action !== "INCOME" ||
              option.incomeMode === session.data.incomeMode)
        )
      ) {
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

  private notifyImmediate(
    session: TelegramAssistanceJobData,
    message: string
  ): Promise<void> {
    return this.deps.bot.sendTelegramMessage(session.chatId, message)
  }
}

class TelegramPostGenerationError extends UnrecoverableError {
  override readonly cause: Error

  constructor(cause: unknown) {
    const normalized =
      cause instanceof Error ? cause : new Error(logErrorMessage(cause))
    super(normalized.message)
    this.name = "UnrecoverableError"
    Object.setPrototypeOf(this, new.target.prototype)
    this.cause = normalized
  }
}

class TelegramRegistrationStatePersistenceError extends Error {
  override readonly cause: Error

  constructor(cause: unknown) {
    const normalized =
      cause instanceof Error ? cause : new Error(logErrorMessage(cause))
    super(
      `Telegram Assistance registration state could not be persisted: ${normalized.message}`
    )
    this.name = "TelegramRegistrationStatePersistenceError"
    this.cause = normalized
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

class TelegramRegisteredNotificationError extends Error {
  override readonly cause: Error

  constructor(cause: unknown) {
    const normalized =
      cause instanceof Error ? cause : new Error(logErrorMessage(cause))
    super(
      `Registered operation notification could not be delivered: ${normalized.message}`
    )
    this.name = "TelegramRegisteredNotificationError"
    this.cause = normalized
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

class TelegramRecoveryError extends Error {
  override readonly cause: Error

  constructor(cause: unknown) {
    const normalized =
      cause instanceof Error ? cause : new Error(logErrorMessage(cause))
    super("Telegram Assistance recovery could not be completed")
    this.name = "TelegramRecoveryError"
    this.cause = normalized
    Object.setPrototypeOf(this, new.target.prototype)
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

function incomeSessionKey(data: TelegramSession["data"]) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        data.incomeMode,
        data.receivedAmount,
        data.receivedDate,
        data.availabilityAccountId,
        data.description,
        data.attachments.map((a) => [
          a.fileId,
          a.messageId,
          a.mimeType,
          a.fileSize,
        ]),
      ])
    )
    .digest("hex")
}
