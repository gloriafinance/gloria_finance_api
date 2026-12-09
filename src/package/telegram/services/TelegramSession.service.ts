import Redis from "ioredis"
import { randomUUID } from "node:crypto"
import { readRedisConnectionOptions } from "@/Shared/helpers/ReadRedisConnectionOptions.helper"
import type { TelegramActor, TelegramSession } from "../types/TelegramFlow.type"

const SESSION_TTL = 30 * 60
const UPDATE_TTL = 48 * 60 * 60
const LOCK_TTL_MS = 60_000

export interface TelegramSessionTransaction {
  read(): Promise<TelegramSession | undefined>
  save(session: TelegramSession): Promise<void>
  clear(): Promise<void>
}

export interface TelegramSessionStore {
  run(
    actor: TelegramActor,
    updateId: number,
    handler: (transaction: TelegramSessionTransaction) => Promise<void>
  ): Promise<void>
}

// Every mutation checks lock ownership, including after a slow external call.
const MUTATE = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
if ARGV[2] == 'delete' then redis.call('DEL', KEYS[2])
else redis.call('SET', KEYS[2], ARGV[3], 'EX', ARGV[4]) end
return 1
`
const RELEASE = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0
`

export class TelegramSessionService implements TelegramSessionStore {
  private static instance: TelegramSessionService

  constructor(private readonly redis: Redis) {}

  static getInstance(): TelegramSessionService {
    if (!this.instance) {
      this.instance = new TelegramSessionService(
        new Redis({
          ...readRedisConnectionOptions(),
          maxRetriesPerRequest: 1,
        })
      )
    }
    return this.instance
  }

  async run(
    actor: TelegramActor,
    updateId: number,
    handler: (transaction: TelegramSessionTransaction) => Promise<void>
  ): Promise<void> {
    const key =
      "telegram:session:" +
      [actor.churchId, actor.userId, actor.chatId]
        .map(encodeURIComponent)
        .join(":")
    const lock = key + ":lock"
    const seen = key + ":update:" + updateId
    const token = randomUUID()
    if ((await this.redis.set(lock, token, "PX", LOCK_TTL_MS, "NX")) !== "OK") {
      // The controller returns a retryable error. Never silently drop an update.
      throw new Error("Telegram session is busy")
    }

    const mutate = async (
      target: string,
      action: string,
      value: string,
      ttl: number
    ) => {
      const result = await this.redis.eval(
        MUTATE,
        2,
        lock,
        target,
        token,
        action,
        value,
        String(ttl)
      )
      if (result !== 1) throw new Error("Telegram session lock expired")
    }

    try {
      if (await this.redis.get(seen)) return
      await handler({
        read: async () => {
          const raw = await this.redis.get(key)
          return raw ? (JSON.parse(raw) as TelegramSession) : undefined
        },
        save: (session) =>
          mutate(key, "set", JSON.stringify(session), SESSION_TTL),
        clear: () => mutate(key, "delete", "", SESSION_TTL),
      })
      await mutate(seen, "set", "1", UPDATE_TTL)
    } finally {
      await this.redis.eval(RELEASE, 1, lock, token)
    }
  }
}
