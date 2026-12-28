import { TelegramAssistanceJob } from "@/package/chatbot/jobs/TelegramAssistance.job"
import { TelegramAssistanceNotificationJob } from "@/package/chatbot/jobs/TelegramAssistanceNotification.job"
import { TelegramPendingOperationService } from "@/package/chatbot/services/TelegramPendingOperation.service"
import {
  buildTelegramIncomeRegistrationJobId,
  buildTelegramAssistanceJobId,
} from "@/package/chatbot/services/TelegramFlow.factory"
import type { TelegramAssistanceJobData } from "@/package/chatbot/types/TelegramFlow.type"
import { jest } from "bun:test"
import Redis from "ioredis"
import { describe, expect, it } from "bun:test"
import {
  markTelegramNotificationStatus,
  type TelegramAssistanceCache,
} from "@/package/chatbot/services/TelegramAssistanceState"

const redisUrl = process.env.REDIS_TEST_URL
const suite = redisUrl ? describe : describe.skip

suite("TelegramAssistanceState Redis integration", () => {
  it("recovers a CASH continuation under lock and ignores stale deliveries after commit", async () => {
    const redis = new Redis(redisUrl!)
    const sessionId = crypto.randomUUID()
    const key = "telegram:assistance:state:v4:church:user:" + sessionId
    const store = new TelegramPendingOperationService(redis)
    const data: TelegramAssistanceJobData = {
      sessionId,
      requestId: "request",
      correlationId: sessionId,
      jobId: buildTelegramAssistanceJobId(sessionId),
      chatId: "chat",
      telegramUserId: "telegram",
      churchId: "church",
      userId: "user",
      action: "INCOME",
      country: "BR",
      lang: "es",
      revision: 0,
      page: 0,
      stepIndex: 4,
      ready: true,
      options: [],
      data: {
        availabilityAccountId: "cash",
        incomeMode: "CASH",
        receivedAmount: "200.00",
        receivedDate: "2026-01-01",
        description: "Oferta",
        attachments: [],
      },
    }
    const access = { can: async () => true, resolve: async () => undefined }
    const notification = new TelegramAssistanceNotificationJob(
      redis,
      access,
      store,
      () => true
    )
    const options = jest.fn(async () => undefined)
    notification.sendOptions = options
    const send = jest.fn(async () => undefined)
    notification.sendTelegramMessage = send
    const generate = jest.fn(
      async () =>
        ({
          operationType: "INCOME",
          requestId: "ai",
          status: "VALID",
          issues: [],
          financialConcept: { status: "UNDEFINED", financialConceptId: null },
        }) as const
    )
    const execute = jest.fn(async () => ({
      financialRecord: {
        getDate: () => new Date("2026-01-01"),
        getAmount: () => 200,
        getFinancialConcept: () => ({ getName: () => "Oferta" }),
        getAvailabilityAccount: () => ({ symbol: "R$", accountName: "Caja" }),
      },
    }))
    const job = new TelegramAssistanceJob({
      cache: redis,
      access,
      pendingOperations: store,
      language: {
        resolve: async () => ({
          country: "BR",
          lang: "es",
          timezone: "America/Sao_Paulo",
        }),
      },
      isActionAvailable: () => true,
      assistance: { generate },
      catalogs: {
        list: async (_, __, step) =>
          step === "FINANCIAL_CONCEPT"
            ? [{ id: "concept", label: "Oferta" }]
            : [{ id: "cash", incomeMode: "CASH", label: "Caja" }],
      },
      incomeRegistration: { execute },
      purchaseRegistration: { execute: jest.fn() },
      notify: async (payload) => {
        await notification.handle(payload)
        return { queued: true, confirmed: false }
      },
    })
    try {
      await job.handle(data)
      expect(options).toHaveBeenCalledTimes(1)
      const state = JSON.parse((await redis.get(key))!)
      expect(state.result).not.toHaveProperty("income")
      expect(state.notification.status).toBe("DELIVERED")
      expect(await store.get(sessionId)).toMatchObject(data.data)
      await store.run(sessionId, async (pending, save) => {
        await expect(store.run(sessionId, async () => {})).rejects.toThrow(
          "busy"
        )
        await save({
          ...pending!,
          selectedFinancialConcept: { id: "concept", name: "Oferta" },
          status: "RESOLVED",
        })
      })
      expect(await store.create(state.pendingOperation)).toBe(false)
      const continuation = {
        ...data,
        requestId: "ai",
        jobId: buildTelegramIncomeRegistrationJobId(sessionId),
        data: { ...data.data, financialConceptId: "concept" },
      }
      await job.handle(continuation)
      await job.handle(continuation)
      expect(
        await markTelegramNotificationStatus(
          redis,
          key,
          "SUPPRESSED",
          state.notification.deliveryId
        )
      ).toBe(false)
      const done = JSON.parse((await redis.get(key))!)
      expect(done.registration.status).toBe("REGISTERED")
      expect(done.notification.status).toBe("DELIVERED")
      expect(done.result).not.toHaveProperty("income")
      const invalidBank = {
        ...done,
        result: {
          ...done.result,
          income: null,
          status: "INVALID",
          issues: [{ field: "", code: "INVALID", message: "invalid" }],
          financialConcept: {
            status: "NOT_EVALUATED",
            financialConceptId: null,
          },
        },
        notification: {
          ...done.notification,
          status: "PENDING",
          deliveryId: "invalid",
        },
      }
      delete invalidBank.registration
      await redis.set(key, JSON.stringify(invalidBank), "EX", 60)
      expect(
        await markTelegramNotificationStatus(redis, key, "DELIVERED", "invalid")
      ).toBe(true)
      expect(JSON.parse((await redis.get(key))!).result.income).toBeNull()
      expect(generate).toHaveBeenCalledTimes(1)
      expect(execute).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenCalledTimes(1)
    } finally {
      await redis.del(key, "telegram:pending_operation:" + sessionId)
      await redis.quit()
    }
  })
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
