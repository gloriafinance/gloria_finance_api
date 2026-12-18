import Redis from "ioredis"
import { describe, expect, it } from "bun:test"
import {
  markTelegramNotificationStatus,
  type TelegramAssistanceCache,
} from "@/package/chatbot/services/TelegramAssistanceState"

const redisUrl = process.env.REDIS_TEST_URL ?? process.env.REDIS_URL
const suite = redisUrl ? describe : describe.skip

suite("TelegramAssistanceState Redis integration", () => {
  it("does not let a stale generation overwrite a concurrent replacement", async () => {
    const redis = new Redis(redisUrl!)
    const cache = redis as unknown as TelegramAssistanceCache
    const key = `test:telegram-assistance-state:${crypto.randomUUID()}`
    const oldState = {
      notification: { deliveryId: "old-delivery", status: "PENDING" },
    }
    const newState = {
      notification: { deliveryId: "new-delivery", status: "PENDING" },
    }

    try {
      for (let attempt = 0; attempt < 25; attempt++) {
        await redis.set(key, JSON.stringify(oldState), "EX", 60)
        await Promise.all([
          markTelegramNotificationStatus(
            cache,
            key,
            "DELIVERED",
            "old-delivery"
          ),
          redis.set(key, JSON.stringify(newState), "EX", 60),
        ])

        expect(JSON.parse((await redis.get(key))!).notification).toEqual(
          newState.notification
        )
      }
    } finally {
      await redis.del(key)
      await redis.quit()
    }
  })
})
