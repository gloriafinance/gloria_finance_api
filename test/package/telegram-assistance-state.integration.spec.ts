import Redis from "ioredis"
import { describe, expect, it } from "bun:test"
import {
  markTelegramNotificationStatus,
  type TelegramAssistanceCache,
} from "@/package/chatbot/services/TelegramAssistanceState"

const redisUrl = process.env.REDIS_TEST_URL
const suite = redisUrl ? describe : describe.skip

suite("TelegramAssistanceState Redis integration", () => {
  it("keeps EXPENSE registration state when a stale manual prompt is marked delivered", async () => {
    const redis = new Redis(redisUrl!)
    const cache = redis as unknown as TelegramAssistanceCache
    const key = `test:telegram-assistance-state:${crypto.randomUUID()}`
    const expenseResult = {
      requestId: "assistance-expense-1",
      operationType: "EXPENSE",
      status: "VALID",
      expense: { date: "2026-10-21", currency: "VES", amount: "1500.00" },
      issues: [],
      financialConcept: {
        financialConceptId: "concept-expense",
        status: "UNDEFINED",
      },
    }
    const promptState = {
      version: 4,
      kind: "SUCCESS",
      result: expenseResult,
      financialConcepts: [
        { financialConceptId: "concept-expense", name: "Combustible" },
      ],
      notification: {
        status: "PENDING",
        updatedAt: 0,
        churchId: "church-1",
        userId: "user-1",
        chatId: "100",
        telegramUserId: "100",
        action: "EXPENSE",
        sessionId: "session-1",
        correlationId: "session-1",
        deliveryId: "prompt",
        lang: "es",
        deliveryType: "MANUAL_CONCEPT_PROMPT",
        message: "Prompt",
      },
    }
    const registeredState = {
      ...promptState,
      registration: { status: "REGISTERED", updatedAt: 1 },
      notification: {
        ...promptState.notification,
        deliveryId: "registered",
        deliveryType: "MESSAGE",
        message: "Gasto registrado",
      },
    }

    try {
      await redis.set(key, JSON.stringify(registeredState), "EX", 60)
      expect(
        await markTelegramNotificationStatus(cache, key, "DELIVERED", "prompt")
      ).toBe(false)
      const preserved = JSON.parse((await redis.get(key))!)
      expect(preserved.registration.status).toBe("REGISTERED")
      expect(preserved.notification.deliveryId).toBe("registered")
      expect(preserved.notification.status).toBe("PENDING")

      expect(
        await markTelegramNotificationStatus(
          cache,
          key,
          "DELIVERED",
          "registered"
        )
      ).toBe(true)
      const delivered = JSON.parse((await redis.get(key))!)
      expect(delivered.registration.status).toBe("REGISTERED")
      expect(delivered.result.expense).toEqual(expenseResult.expense)
      expect(delivered.notification.status).toBe("DELIVERED")
    } finally {
      await redis.del(key)
      await redis.quit()
    }
  })

  it("does not let a stale generation overwrite a concurrent replacement", async () => {
    const redis = new Redis(redisUrl!)
    const cache = redis as unknown as TelegramAssistanceCache
    const key = `test:telegram-assistance-state:${crypto.randomUUID()}`
    const oldState = {
      version: 4,
      kind: "SUCCESS",
      result: {
        requestId: "assistance-1",
        operationType: "PURCHASE",
        status: "VALID",
        purchase: {
          purchaseDate: "2026-10-03",
          currency: null,
          total: "85.92",
          tax: "7.50",
          items: [
            { name: "Product", quantity: "48", price: "1.89", total: "85.92" },
          ],
        },
        issues: [],
        financialConcept: {
          financialConceptId: "concept-1",
          status: "MATCHED",
        },
      },
      financialConcepts: [
        { financialConceptId: "concept-1", name: "Purchase" },
      ],
      notification: {
        status: "PENDING",
        updatedAt: 0,
        churchId: "church-1",
        userId: "user-1",
        chatId: "100",
        telegramUserId: "100",
        action: "PURCHASE",
        sessionId: "session-1",
        correlationId: "session-1",
        deliveryId: "old-delivery",
        lang: "es",
        deliveryType: "MESSAGE",
        message: "Purchase",
      },
    }
    const newState = {
      ...oldState,
      notification: { ...oldState.notification, deliveryId: "new-delivery" },
    }

    try {
      for (let attempt = 0; attempt < 25; attempt++) {
        await redis.set(key, JSON.stringify(oldState), "EX", 60)
        expect(
          await markTelegramNotificationStatus(
            cache,
            key,
            "DELIVERED",
            "old-delivery"
          )
        ).toBe(true)
        const updated = JSON.parse((await redis.get(key))!)
        expect(updated.result.issues).toEqual([])
        expect(updated.result.purchase.items).toHaveLength(1)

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

        const finalState = JSON.parse((await redis.get(key))!)
        expect(finalState.notification).toEqual(newState.notification)
        expect(finalState.result.issues).toEqual([])
        expect(finalState.result.purchase.items).toHaveLength(1)
      }
    } finally {
      await redis.del(key)
      await redis.quit()
    }
  })
})
