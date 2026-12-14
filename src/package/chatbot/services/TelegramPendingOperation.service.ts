import Redis from "ioredis"
import { randomUUID } from "node:crypto"
import { readRedisConnectionOptions } from "@/Shared/helpers/ReadRedisConnectionOptions.helper"
import type { TelegramPendingOperation } from "../types/TelegramPendingOperation.type"
import { PAGE_SIZE } from "../types/TelegramFlow.type"
import type { InlineKeyboard } from "./ChatBot.service"
import type { telegramFlowText } from "../localization/TelegramFlow.localization"

const PENDING_OPERATION_TTL_SECONDS = 172800 // 48 hours
const LOCK_TTL_MS = 30_000

export const pendingOperationCallbackData = (
  operation: Pick<TelegramPendingOperation, "sessionId" | "revision">,
  value: string
): string => ["c", operation.sessionId, operation.revision, value].join(":")

export function parsePendingConceptCallback(
  operation: Pick<TelegramPendingOperation, "sessionId" | "revision">,
  data?: string
): string | undefined {
  if (!data) return undefined
  const parts = data.split(":")
  if (
    parts.length !== 4 ||
    parts[0] !== "c" ||
    parts[1] !== operation.sessionId ||
    parts[2] !== String(operation.revision)
  ) {
    return undefined
  }
  return parts[3]
}

export function getPendingOperationSessionId(
  data?: string
): string | undefined {
  if (!data) return undefined
  const parts = data.split(":")
  if (parts.length === 4 && parts[0] === "c" && parts[1]) {
    return parts[1]
  }
  return undefined
}

export function buildPendingConceptKeyboard(
  operation: TelegramPendingOperation,
  text: ReturnType<typeof telegramFlowText>
): InlineKeyboard {
  const keyboard: InlineKeyboard = []
  const start = operation.page * PAGE_SIZE
  const pageOptions = operation.options.slice(start, start + PAGE_SIZE)

  pageOptions.forEach((item, index) => {
    keyboard.push([
      {
        text: item.label,
        callback_data: pendingOperationCallbackData(
          operation,
          String(start + index)
        ),
      },
    ])
  })

  const navigation = []
  if (operation.page > 0) {
    navigation.push({
      text: text.previous,
      callback_data: pendingOperationCallbackData(operation, "previous"),
    })
  }
  if (start + PAGE_SIZE < operation.options.length) {
    navigation.push({
      text: text.next,
      callback_data: pendingOperationCallbackData(operation, "next"),
    })
  }
  if (navigation.length) {
    keyboard.push(navigation)
  }

  keyboard.push([
    {
      text: text.cancel,
      callback_data: pendingOperationCallbackData(operation, "cancel"),
    },
  ])

  return keyboard
}

export interface TelegramPendingOperationStore {
  get(sessionId: string): Promise<TelegramPendingOperation | undefined>
  save(operation: TelegramPendingOperation): Promise<void>
  run(
    sessionId: string,
    handler: (operation: TelegramPendingOperation | undefined) => Promise<void>
  ): Promise<void>
}

const RELEASE = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0
`

export class TelegramPendingOperationService implements TelegramPendingOperationStore {
  private static instance: TelegramPendingOperationService

  constructor(private readonly redis: Redis) {}

  static getInstance(): TelegramPendingOperationService {
    if (!this.instance) {
      this.instance = new TelegramPendingOperationService(
        new Redis({
          ...readRedisConnectionOptions(),
          maxRetriesPerRequest: 1,
        })
      )
    }
    return this.instance
  }

  private key(sessionId: string): string {
    return `telegram:pending_operation:${sessionId}`
  }

  async get(sessionId: string): Promise<TelegramPendingOperation | undefined> {
    const raw = await this.redis.get(this.key(sessionId))
    return raw ? (JSON.parse(raw) as TelegramPendingOperation) : undefined
  }

  async save(operation: TelegramPendingOperation): Promise<void> {
    const key = this.key(operation.sessionId)
    const now = Date.now()
    const remainingSeconds = Math.max(
      1,
      Math.floor((operation.expiresAt - now) / 1000)
    )
    const ttl = Math.min(remainingSeconds, PENDING_OPERATION_TTL_SECONDS)
    await this.redis.set(key, JSON.stringify(operation), "EX", ttl)
  }

  async run(
    sessionId: string,
    handler: (operation: TelegramPendingOperation | undefined) => Promise<void>
  ): Promise<void> {
    const key = this.key(sessionId)
    const lock = `${key}:lock`
    const token = randomUUID()

    if ((await this.redis.set(lock, token, "PX", LOCK_TTL_MS, "NX")) !== "OK") {
      throw new Error("Telegram pending operation is busy")
    }

    try {
      const raw = await this.redis.get(key)
      const operation = raw
        ? (JSON.parse(raw) as TelegramPendingOperation)
        : undefined
      await handler(operation)
    } finally {
      await this.redis.eval(RELEASE, 1, lock, token)
    }
  }
}
