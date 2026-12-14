import Redis from "ioredis"
import { randomUUID } from "node:crypto"
import { readRedisConnectionOptions } from "@/Shared/helpers/ReadRedisConnectionOptions.helper"
import type { TelegramPendingOperation } from "../types/TelegramPendingOperation.type"
import { PAGE_SIZE } from "../types/TelegramFlow.type"
import type { InlineKeyboard } from "./ChatBot.service"
import type { telegramFlowText } from "../localization/TelegramFlow.localization"

const PENDING_OPERATION_TTL_SECONDS = 172800 // 48 hours
const LOCK_TTL_MS = 30_000
const VALID_REVISION = /^\d+$/
const VALID_CALLBACK_VALUE = /^(?:cancel|next|previous|\d+)$/

export type ParsedPendingCallback =
  | { kind: "current"; value: string }
  | { kind: "stale"; revision: number }
  | { kind: "invalid" }

export const pendingOperationCallbackData = (
  operation: Pick<TelegramPendingOperation, "sessionId" | "revision">,
  value: string
): string => ["c", operation.sessionId, operation.revision, value].join(":")

export function classifyPendingConceptCallback(
  operation: Pick<TelegramPendingOperation, "sessionId" | "revision">,
  data?: string
): ParsedPendingCallback {
  if (!data) return { kind: "invalid" }
  const parts = data.split(":")
  if (
    parts.length !== 4 ||
    parts[0] !== "c" ||
    parts[1] !== operation.sessionId ||
    !VALID_REVISION.test(parts[2] ?? "") ||
    !VALID_CALLBACK_VALUE.test(parts[3] ?? "")
  ) {
    return { kind: "invalid" }
  }
  const revision = Number(parts[2])
  if (revision === operation.revision) {
    return { kind: "current", value: parts[3]! }
  }
  if (revision < operation.revision) {
    return { kind: "stale", revision }
  }
  return { kind: "invalid" }
}

export function parsePendingConceptCallback(
  operation: Pick<TelegramPendingOperation, "sessionId" | "revision">,
  data?: string
): string | undefined {
  const parsed = classifyPendingConceptCallback(operation, data)
  return parsed.kind === "current" ? parsed.value : undefined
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
  create(operation: TelegramPendingOperation): Promise<boolean>
  run(
    sessionId: string,
    handler: (
      operation: TelegramPendingOperation | undefined,
      save: (operation: TelegramPendingOperation) => Promise<void>
    ) => Promise<void>
  ): Promise<void>
}

// Atomically verify lock ownership and ensure the operation key has not expired.
const MUTATE = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
if redis.call('EXISTS', KEYS[2]) == 0 then return -1 end
redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3])
return 1
`

const RELEASE = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0
`

const CREATE_INITIAL = `
if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
return 1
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

  async create(operation: TelegramPendingOperation): Promise<boolean> {
    const key = this.key(operation.sessionId)
    const now = Date.now()
    if (operation.expiresAt <= now) return false
    const remainingSeconds = Math.max(
      1,
      Math.floor((operation.expiresAt - now) / 1000)
    )
    const ttl = Math.min(remainingSeconds, PENDING_OPERATION_TTL_SECONDS)
    const result = await this.redis.eval(
      CREATE_INITIAL,
      1,
      key,
      JSON.stringify(operation),
      String(ttl)
    )
    return result === 1
  }

  async run(
    sessionId: string,
    handler: (
      operation: TelegramPendingOperation | undefined,
      save: (operation: TelegramPendingOperation) => Promise<void>
    ) => Promise<void>
  ): Promise<void> {
    const key = this.key(sessionId)
    const lock = `${key}:lock`
    const token = randomUUID()

    if ((await this.redis.set(lock, token, "PX", LOCK_TTL_MS, "NX")) !== "OK") {
      throw new Error("Telegram pending operation is busy")
    }

    const save = async (op: TelegramPendingOperation) => {
      const now = Date.now()
      if (op.expiresAt <= now) {
        throw new Error("Telegram pending operation expired")
      }
      const remainingSeconds = Math.max(
        1,
        Math.floor((op.expiresAt - now) / 1000)
      )
      const ttl = Math.min(remainingSeconds, PENDING_OPERATION_TTL_SECONDS)
      const result = await this.redis.eval(
        MUTATE,
        2,
        lock,
        key,
        token,
        JSON.stringify(op),
        String(ttl)
      )
      if (result === -1) {
        throw new Error("Telegram pending operation expired")
      }
      if (result !== 1) {
        throw new Error("Telegram pending operation lock expired")
      }
    }

    try {
      const raw = await this.redis.get(key)
      const operation = raw
        ? (JSON.parse(raw) as TelegramPendingOperation)
        : undefined
      await handler(operation, save)
    } finally {
      await this.redis.eval(RELEASE, 1, lock, token)
    }
  }
}
