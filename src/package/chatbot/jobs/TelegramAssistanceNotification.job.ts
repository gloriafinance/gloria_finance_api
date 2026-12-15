import Redis from "ioredis"
import { UnrecoverableError } from "bullmq"
import type { IJob } from "@/package/queue/domain"
import { Logger } from "@/Shared/adapter"
import { readRedisConnectionOptions } from "@/Shared/helpers/ReadRedisConnectionOptions.helper"
import { QueueRegistry } from "@/package/queue/infrastructure/QueueRegistry"
import { TelegramChatBotService } from "../services/ChatBot.service"
import { validateGloriaAssistanceResponse } from "../services/GloriaAssistance.client"
import { buildTelegramAccess } from "../services/TelegramFlow.factory"
import {
  telegramFlowText,
  telegramManualConceptSelectionMessage,
} from "../localization/TelegramFlow.localization"
import {
  TelegramPendingOperationService,
  buildPendingConceptKeyboard,
  type TelegramPendingOperationStore,
} from "../services/TelegramPendingOperation.service"
import {
  markTelegramNotificationStatus,
  parseTelegramAssistanceState,
  TELEGRAM_ASSISTANCE_STATE_VERSION,
  type TelegramAssistanceCache,
  type ParsedTelegramAssistanceState,
} from "../services/TelegramAssistanceState"
import type { TelegramAccess } from "../services/TelegramAccess.service"
import type { TelegramPendingOperation } from "../types/TelegramPendingOperation.type"

export const TELEGRAM_ASSISTANCE_NOTIFICATION_JOB =
  "TelegramAssistanceNotificationJob"
const TELEGRAM_ASSISTANCE_STATE_KEY_PREFIX = "telegram:assistance:state:v4"
const RECOVERY_KIND = "RECOVER_PENDING"
const DELIVERING_LEASE_MS = 60_000

type TelegramAssistanceNotificationCache = TelegramAssistanceCache & {
  scan?: Redis["scan"]
}

export class TelegramAssistanceNotificationJob
  extends TelegramChatBotService
  implements IJob
{
  private logger = Logger(TelegramAssistanceNotificationJob.name)
  private readonly pendingOperations?: TelegramPendingOperationStore

  constructor(
    private readonly cache: TelegramAssistanceNotificationCache = new Redis({
      ...readRedisConnectionOptions(),
      maxRetriesPerRequest: 1,
    }),
    private readonly access: Pick<
      TelegramAccess,
      "can"
    > = buildTelegramAccess(),
    pendingOperations?: TelegramPendingOperationStore
  ) {
    super()
    this.pendingOperations = pendingOperations
  }

  async handle(args: unknown): Promise<void> {
    if (isRecoveryPayload(args)) {
      await this.recoverPendingNotifications()
      return
    }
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
    if (
      state.notification.status === "DELIVERED" ||
      state.notification.status === "SUPPRESSED"
    )
      return
    if (!canDeliverTelegramAssistanceNotification(state)) {
      this.logger.warn("telegram.assistance.notification_skipped", {
        sessionId: state.notification.sessionId,
        correlationId: state.notification.correlationId,
        stateKey: args.stateKey,
        generationStatus: state.generationStatus,
      })
      return
    }

    const authorized = await this.access.can(
      {
        churchId: state.notification.churchId,
        userId: state.notification.userId,
        chatId: state.notification.chatId,
        telegramUserId: state.notification.telegramUserId,
        memberId: state.notification.memberId,
      },
      state.notification.action
    )
    if (!authorized) {
      await markTelegramNotificationStatus(
        this.cache,
        args.stateKey,
        "SUPPRESSED"
      )
      this.logger.warn("telegram.assistance.notification_suppressed", {
        sessionId: state.notification.sessionId,
        correlationId: state.notification.correlationId,
        stateKey: args.stateKey,
        reason: "permission_revoked",
      })
      return
    }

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

    if (state.notification.deliveryType === "MANUAL_CONCEPT_PROMPT") {
      const delivered = await this.sendManualConceptPrompt(state, args.stateKey)
      if (!delivered) return
    } else {
      await this.sendTelegramMessage(
        state.notification.chatId,
        state.notification.message
      )
    }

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

  private async sendManualConceptPrompt(
    state: Extract<ParsedTelegramAssistanceState, { version: 4 }>,
    stateKey: string
  ): Promise<boolean> {
    const notification = state.notification
    const operation = await this.getOrCreatePendingOperation(state)
    if (!operation) {
      await markTelegramNotificationStatus(this.cache, stateKey, "SUPPRESSED")
      this.logger.warn("telegram.assistance.manual_prompt_suppressed", {
        sessionId: notification.sessionId,
        correlationId: notification.correlationId,
        reason: "pending_operation_terminal_or_expired",
      })
      return false
    }

    const response = validateGloriaAssistanceResponse(
      operation.assistanceResponse,
      operation.options.map((option) => option.id)
    )
    let message = telegramManualConceptSelectionMessage(
      notification.lang,
      response
    )
    const text = telegramFlowText(notification.lang)
    if (!operation.options.length) message += "\n" + text.empty
    await this.sendOptions(
      notification.chatId,
      message,
      buildPendingConceptKeyboard(operation, text)
    )
    return true
  }

  private async getOrCreatePendingOperation(
    state: Extract<ParsedTelegramAssistanceState, { version: 4 }>
  ): Promise<TelegramPendingOperation | undefined> {
    if (state.kind !== "SUCCESS" || !state.pendingOperation) {
      throw new Error("Manual concept prompt context is missing")
    }

    const notification = state.notification
    const store =
      this.pendingOperations ?? TelegramPendingOperationService.getInstance()
    const existing = await store.get(notification.sessionId)
    if (existing) {
      this.assertOperationIdentity(existing, notification)
      if (
        existing.status === "RESOLVED" ||
        existing.status === "CANCELLED" ||
        existing.expiresAt <= Date.now()
      ) {
        return undefined
      }
      return existing
    }

    const candidate = state.pendingOperation
    this.assertOperationIdentity(candidate, notification)
    if (candidate.expiresAt <= Date.now()) return undefined

    const created = await store.create(candidate)
    if (created) return candidate

    const concurrent = await store.get(notification.sessionId)
    if (!concurrent) {
      if (candidate.expiresAt <= Date.now()) return undefined
      throw new Error(
        "Telegram pending operation disappeared after concurrent creation"
      )
    }
    this.assertOperationIdentity(concurrent, notification)
    if (
      concurrent.status === "RESOLVED" ||
      concurrent.status === "CANCELLED" ||
      concurrent.expiresAt <= Date.now()
    ) {
      return undefined
    }
    return concurrent
  }

  private assertOperationIdentity(
    operation: TelegramPendingOperation,
    notification: ParsedTelegramAssistanceState["notification"]
  ): void {
    if (
      operation.sessionId !== notification.sessionId ||
      operation.operationType !== notification.action ||
      operation.churchId !== notification.churchId ||
      operation.userId !== notification.userId ||
      operation.chatId !== notification.chatId ||
      operation.telegramUserId !== notification.telegramUserId ||
      (operation.memberId ?? undefined) !== (notification.memberId ?? undefined)
    ) {
      throw new Error("Telegram pending operation identity does not match")
    }
  }

  private async recoverPendingNotifications(): Promise<void> {
    const scan = this.cache.scan
    if (!scan) return

    const queue = QueueRegistry.getInstance().getQueue(
      TELEGRAM_ASSISTANCE_NOTIFICATION_JOB
    )
    if (!queue)
      throw new Error("Telegram Assistance notification queue unavailable")

    let cursor = "0"
    do {
      const [nextCursor, keys] = await this.cache.scan!(
        cursor,
        "MATCH",
        `${TELEGRAM_ASSISTANCE_STATE_KEY_PREFIX}:*`,
        "COUNT",
        "100"
      )
      cursor = nextCursor
      for (const stateKey of keys) {
        const raw = await this.cache.get(stateKey)
        if (!raw) continue
        let parsed: unknown
        try {
          parsed = JSON.parse(raw)
        } catch {
          continue
        }
        const state = parseTelegramAssistanceState(parsed)
        if (!state || state.version !== TELEGRAM_ASSISTANCE_STATE_VERSION) {
          continue
        }
        if (!canDeliverTelegramAssistanceNotification(state)) continue
        if (!isNotificationPendingRecovery(state)) continue
        await this.enqueue(stateKey, state)
      }
    } while (cursor !== "0")
  }

  private async enqueue(
    stateKey: string,
    state: Extract<ParsedTelegramAssistanceState, { version: 4 }>
  ): Promise<void> {
    if (state.version !== TELEGRAM_ASSISTANCE_STATE_VERSION) return
    const queue = QueueRegistry.getInstance().getQueue(
      TELEGRAM_ASSISTANCE_NOTIFICATION_JOB
    )
    if (!queue)
      throw new Error("Telegram Assistance notification queue unavailable")

    const payload: TelegramAssistanceNotificationPayload = {
      ...state.notification,
      stateKey,
    }
    const jobId = buildTelegramAssistanceNotificationJobId(
      state.notification.sessionId
    )
    const existing = await queue.getJob(jobId)
    if (existing) {
      const currentState = await existing.getState()
      if (
        currentState === "waiting" ||
        currentState === "active" ||
        currentState === "delayed" ||
        currentState === "prioritized"
      ) {
        return
      }
      if (currentState === "completed") {
        const existingData = existing.data as {
          stateKey?: unknown
          deliveryId?: unknown
        }
        if (
          existingData.stateKey === stateKey &&
          existingData.deliveryId === state.notification.deliveryId
        ) {
          return
        }
        await existing.remove()
      }
      if (currentState === "failed") await existing.remove()
    }
    await queue.add(TELEGRAM_ASSISTANCE_NOTIFICATION_JOB, payload, {
      jobId,
      attempts: 3,
      backoff: { type: "exponential", delay: 5000 },
      removeOnComplete: { age: 172800 },
      removeOnFail: { age: 604800 },
    })
  }
}

export type TelegramAssistanceNotificationPayload = {
  chatId: string
  message: string
  stateKey: string
  sessionId: string
  correlationId: string
  deliveryId: string
  lang: string
  deliveryType: "MESSAGE" | "MANUAL_CONCEPT_PROMPT"
  churchId?: string
  userId?: string
  telegramUserId?: string
  memberId?: string
  action?: "PURCHASE" | "INCOME" | "EXPENSE"
}

export function buildTelegramAssistanceNotificationJobId(
  sessionId: string
): string {
  return `telegram-notification-${sessionId}`
}

function isRecoveryPayload(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (isRecord(value) && value.kind === RECOVERY_KIND) ||
    (isRecord(value) && Object.keys(value).length === 0)
  )
}

function isNotificationPendingRecovery(
  state: Extract<ParsedTelegramAssistanceState, { version: 4 }>
): boolean {
  return (
    state.notification.status === "PENDING" ||
    (state.notification.status === "DELIVERING" &&
      Date.now() - state.notification.updatedAt >= DELIVERING_LEASE_MS)
  )
}

export function canDeliverTelegramAssistanceNotification(
  state: Extract<ParsedTelegramAssistanceState, { version: 4 }>
): boolean {
  return state.kind === "SUCCESS"
    ? state.generationStatus === "COMPLETED"
    : state.generationStatus === "TERMINAL"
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
    payload.correlationId.length > 0 &&
    typeof payload.deliveryId === "string" &&
    payload.deliveryId.length > 0 &&
    typeof payload.lang === "string" &&
    payload.lang.length > 0 &&
    (payload.deliveryType === "MESSAGE" ||
      payload.deliveryType === "MANUAL_CONCEPT_PROMPT") &&
    (payload.churchId === undefined ||
      (typeof payload.churchId === "string" && payload.churchId.length > 0)) &&
    (payload.userId === undefined ||
      (typeof payload.userId === "string" && payload.userId.length > 0)) &&
    (payload.telegramUserId === undefined ||
      (typeof payload.telegramUserId === "string" &&
        payload.telegramUserId.length > 0)) &&
    (payload.memberId === undefined ||
      (typeof payload.memberId === "string" && payload.memberId.length > 0)) &&
    (payload.action === undefined ||
      payload.action === "PURCHASE" ||
      payload.action === "INCOME" ||
      payload.action === "EXPENSE")
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}
