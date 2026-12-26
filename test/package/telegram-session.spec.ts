import { describe, expect, it } from "bun:test"
import type Redis from "ioredis"
import { TelegramSessionService } from "@/package/chatbot/services/TelegramSession.service"
import type { TelegramSessionTransaction } from "@/package/chatbot/services/TelegramSession.service"
import type {
  TelegramActor,
  TelegramSession,
} from "@/package/chatbot/types/TelegramFlow.type"

class FakeRedis {
  readonly values = new Map<string, string>()

  async set(
    key: string,
    value: string,
    _mode?: string,
    _ttl?: number,
    option?: string
  ) {
    if (option === "NX" && this.values.has(key)) return null
    this.values.set(key, value)
    return "OK"
  }

  async get(key: string) {
    return this.values.get(key) ?? null
  }

  async eval(script: string, _numKeys: number, ...args: string[]) {
    if (script.includes("'SET'")) {
      const [lock, target, token, action, value] = args
      if (this.values.get(lock!) !== token) return 0
      if (action === "delete") this.values.delete(target!)
      else this.values.set(target!, value!)
      return 1
    }

    const [lock, token] = args
    if (this.values.get(lock!) !== token) return 0
    this.values.delete(lock!)
    return 1
  }
}

const actor: TelegramActor = {
  churchId: "church-1",
  userId: "user-1",
  chatId: "100",
  telegramUserId: "100",
}

const sessionKey =
  "telegram:session:" +
  [actor.churchId, actor.userId, actor.chatId].map(encodeURIComponent).join(":")
const lockKey = sessionKey + ":lock"

const session = (
  overrides: Partial<TelegramSession> = {}
): TelegramSession => ({
  ...actor,
  sessionId: "session-1",
  action: "PURCHASE",
  lang: "es",
  country: "BR",
  stepIndex: 0,
  revision: 0,
  page: 0,
  options: [],
  data: { attachments: [] },
  ready: false,
  ...overrides,
})

const build = () => {
  const redis = new FakeRedis()
  return {
    redis,
    service: new TelegramSessionService(redis as unknown as Redis),
  }
}

describe("TelegramSessionService", () => {
  it("persists the session and ignores a repeated update id", async () => {
    const { redis, service } = build()
    let runs = 0

    const handler = async (transaction: TelegramSessionTransaction) => {
      runs++
      await transaction.save(session())
    }

    await service.run(actor, 1, handler)
    await service.run(actor, 1, handler)

    expect(runs).toBe(1)
    expect(JSON.parse(redis.values.get(sessionKey)!).sessionId).toBe(
      "session-1"
    )
    expect(redis.values.has(sessionKey + ":update:1")).toBe(true)
  })

  it("loads the stored session for a new update", async () => {
    const { service } = build()
    let loaded: TelegramSession | undefined

    await service.run(actor, 1, (transaction) => transaction.save(session()))
    await service.run(actor, 2, async (transaction) => {
      loaded = await transaction.read()
    })

    expect(loaded?.sessionId).toBe("session-1")
  })

  it("round-trips INCOME session fields without converting the amount or date", async () => {
    const { service } = build()
    const income = session({
      action: "INCOME",
      stepIndex: 4,
      revision: 4,
      ready: true,
      data: {
        availabilityAccountId: "cash-1",
        incomeMode: "CASH",
        receivedAmount: "100.10",
        receivedDate: "2026-12-24",
        description: "Ofrenda del domingo",
        attachments: [],
      },
    })

    await service.run(actor, 1, (transaction) => transaction.save(income))
    await service.run(actor, 2, async (transaction) => {
      expect(await transaction.read()).toEqual(income)
    })
  })

  it("clears the stored session", async () => {
    const { redis, service } = build()

    await service.run(actor, 1, (transaction) => transaction.save(session()))
    await service.run(actor, 2, (transaction) => transaction.clear())

    expect(redis.values.has(sessionKey)).toBe(false)
  })

  it("rejects an update while another one holds the lock", async () => {
    const { redis, service } = build()
    redis.values.set(lockKey, "another-update")

    await expect(service.run(actor, 1, async () => undefined)).rejects.toThrow(
      "Telegram session is busy"
    )
  })

  it("releases the lock and the update marker after a failure", async () => {
    const { redis, service } = build()

    await expect(
      service.run(actor, 1, async () => {
        throw new Error("processing failed")
      })
    ).rejects.toThrow("processing failed")

    expect(redis.values.has(lockKey)).toBe(false)
    expect(redis.values.has(sessionKey + ":update:1")).toBe(false)

    let retried = 0
    await service.run(actor, 1, async () => {
      retried++
    })
    expect(retried).toBe(1)
  })

  it("fails the write when the lock lease was lost during processing", async () => {
    const { redis, service } = build()

    await expect(
      service.run(actor, 1, async (transaction) => {
        redis.values.delete(lockKey)
        await transaction.save(session())
      })
    ).rejects.toThrow("Telegram session lock expired")

    expect(redis.values.has(sessionKey)).toBe(false)
  })
})
