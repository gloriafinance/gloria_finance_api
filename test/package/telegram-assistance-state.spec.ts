import { describe, expect, it } from "bun:test"
import {
  markTelegramNotificationStatus,
  parseTelegramAssistanceState,
  type TelegramAssistanceCache,
} from "@/package/chatbot/services/TelegramAssistanceState"
import { validateGloriaAssistanceResponse } from "@/package/chatbot/services/GloriaAssistance.client"

const notification = {
  status: "PENDING",
  updatedAt: 0,
  churchId: "church-1",
  userId: "user-1",
  chatId: "100",
  telegramUserId: "100",
  action: "PURCHASE",
  sessionId: "session-1",
  correlationId: "correlation-1",
  deliveryId: "delivery-1",
  lang: "es",
  deliveryType: "MESSAGE",
  message: "Resultado",
}

describe("TelegramAssistanceState", () => {
  it("parses a success envelope without trusting the cached result type", () => {
    const result = { unexpected: true }

    expect(
      parseTelegramAssistanceState({
        version: 4,
        kind: "SUCCESS",
        result,
        financialConcepts: [],
        notification,
      })
    ).toEqual({
      version: 4,
      kind: "SUCCESS",
      result,
      financialConcepts: [],
      notification,
    })
  })

  it("rejects a success state without its required result", () => {
    expect(
      parseTelegramAssistanceState({
        version: 4,
        kind: "SUCCESS",
        notification,
      })
    ).toBeUndefined()
  })

  it("rejects removed generation state fields from the v4 contract", () => {
    expect(
      parseTelegramAssistanceState({
        version: 4,
        kind: "SUCCESS",
        generationStatus: "COMPLETED",
        result: {},
        financialConcepts: [],
        notification,
      })
    ).toBeUndefined()
  })

  it("parses failure metadata and rejects invalid optional fields", () => {
    const state = parseTelegramAssistanceState({
      version: 4,
      kind: "FAILURE",
      failureCategory: "timeout",
      retryable: true,
      requestId: "erp-request-1",
      correlationId: "session-1",
      assistanceRequestId: "assistance-request-1",
      httpStatus: 504,
      errorCode: "AI_PROVIDER_TIMEOUT",
      notification,
    })

    expect(state).toEqual({
      version: 4,
      kind: "FAILURE",
      failureCategory: "timeout",
      retryable: true,
      requestId: "erp-request-1",
      correlationId: "session-1",
      assistanceRequestId: "assistance-request-1",
      httpStatus: 504,
      errorCode: "AI_PROVIDER_TIMEOUT",
      notification,
    })

    expect(
      parseTelegramAssistanceState({
        version: 4,
        kind: "FAILURE",
        failureCategory: "timeout",
        retryable: true,
        requestId: "erp-request-1",
        correlationId: "session-1",
        httpStatus: 600,
        notification,
      })
    ).toBeUndefined()
  })

  it("updates notification state only for a valid cached envelope", async () => {
    const assistanceResult = {
      requestId: "assistance-1",
      operationType: "PURCHASE" as const,
      status: "VALID" as const,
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
        status: "MATCHED" as const,
      },
    }
    let stored = JSON.stringify({
      version: 4,
      kind: "SUCCESS",
      result: assistanceResult,
      financialConcepts: [
        { financialConceptId: "concept-1", name: "Purchase" },
      ],
      extraEmptyArray: [],
      extraNull: null,
      notification,
    })
    const cache: TelegramAssistanceCache = {
      get: async () => stored,
      set: async (_key, value) => {
        stored = value
        return "OK"
      },
      eval: async (_script, _keyCount, _key, expectedRaw, nextRaw, _ttl) => {
        if (stored !== expectedRaw) return 0
        stored = nextRaw
        return 1
      },
    }

    const updated = await markTelegramNotificationStatus(
      cache,
      "state-key",
      "DELIVERED",
      "delivery-1"
    )

    expect(updated).toBe(true)
    const updatedState = JSON.parse(stored)
    expect(updatedState.notification.status).toBe("DELIVERED")
    expect(updatedState.result.issues).toEqual([])
    expect(updatedState.result.purchase.items).toEqual([
      { name: "Product", quantity: "48", price: "1.89", total: "85.92" },
    ])
    expect(updatedState.extraEmptyArray).toEqual([])
    expect(updatedState.extraNull).toBeNull()
    expect(
      validateGloriaAssistanceResponse(
        updatedState.result,
        "PURCHASE",
        updatedState.financialConcepts.map(
          (concept: { financialConceptId: string }) =>
            concept.financialConceptId
        )
      )
    ).toEqual(assistanceResult)
  })

  it("parses EXPENSE pending operations without accepting type or identity mismatches", () => {
    const notificationExpense = {
      ...notification,
      action: "EXPENSE",
      deliveryType: "MANUAL_CONCEPT_PROMPT",
    }
    const pendingExpense = {
      sessionId: "session-1",
      requestId: "assistance-expense-1",
      operationType: "EXPENSE",
      churchId: "church-1",
      userId: "user-1",
      chatId: "100",
      telegramUserId: "100",
      costCenterId: "cost-1",
      availabilityAccountId: "account-1",
      description: "Combustible",
      attachments: [{ fileId: "file-1", mimeType: "image/jpeg", messageId: 1 }],
      assistanceResponse: {
        requestId: "assistance-expense-1",
        operationType: "EXPENSE",
        status: "VALID",
        expense: { date: "2026-10-21", currency: "VES", amount: "1500.00" },
        issues: [],
        financialConcept: {
          financialConceptId: null,
          status: "UNDEFINED",
        },
      },
      options: [{ id: "concept-expense", label: "Combustible" }],
      status: "PENDING",
      revision: 0,
      page: 0,
      createdAt: 1,
      expiresAt: 172800001,
    }
    const base = {
      version: 4,
      kind: "SUCCESS",
      result: pendingExpense.assistanceResponse,
      financialConcepts: [
        { financialConceptId: "concept-expense", name: "Combustible" },
      ],
      pendingOperation: pendingExpense,
      notification: notificationExpense,
    }

    expect(parseTelegramAssistanceState(base)).toEqual({
      version: 4,
      kind: "SUCCESS",
      result: base.result,
      financialConcepts: base.financialConcepts,
      pendingOperation: pendingExpense,
      notification: notificationExpense,
    })

    expect(
      parseTelegramAssistanceState({
        ...base,
        pendingOperation: {
          ...pendingExpense,
          assistanceResponse: {
            ...pendingExpense.assistanceResponse,
            operationType: "PURCHASE",
          },
        },
      })
    ).toBeUndefined()

    expect(
      parseTelegramAssistanceState({
        ...base,
        pendingOperation: { ...pendingExpense, operationType: "INCOME" },
      })
    ).toBeUndefined()

    expect(
      parseTelegramAssistanceState({
        ...base,
        pendingOperation: { ...pendingExpense, churchId: "church-2" },
      })
    ).toBeUndefined()

    expect(
      parseTelegramAssistanceState({
        ...base,
        pendingOperation: { ...pendingExpense, sessionId: "session-2" },
      })
    ).toBeUndefined()
  })

  it("updates an EXPENSE notification generation without altering its extraction", async () => {
    const expenseResult = {
      requestId: "assistance-expense-1",
      operationType: "EXPENSE" as const,
      status: "VALID" as const,
      expense: { date: "2026-10-21", currency: "VES", amount: "1500.00" },
      issues: [],
      financialConcept: {
        financialConceptId: "concept-expense",
        status: "MATCHED" as const,
      },
    }
    let stored = JSON.stringify({
      version: 4,
      kind: "SUCCESS",
      result: expenseResult,
      financialConcepts: [
        { financialConceptId: "concept-expense", name: "Combustible" },
      ],
      notification: { ...notification, action: "EXPENSE" },
    })
    const cache: TelegramAssistanceCache = {
      get: async () => stored,
      set: async (_key, value) => {
        stored = value
        return "OK"
      },
      eval: async (_script, _keyCount, _key, expectedRaw, nextRaw, _ttl) => {
        if (stored !== expectedRaw) return 0
        stored = nextRaw
        return 1
      },
    }

    expect(
      await markTelegramNotificationStatus(
        cache,
        "state-key",
        "DELIVERED",
        "delivery-1"
      )
    ).toBe(true)
    const updated = JSON.parse(stored)
    expect(updated.result).toEqual(expenseResult)
    expect(updated.notification.action).toBe("EXPENSE")
    expect(updated.notification.status).toBe("DELIVERED")
  })

  it("retries a same-generation CAS loss but never overwrites a later delivery generation", async () => {
    let stored = JSON.stringify({
      version: 4,
      kind: "FAILURE",
      failureCategory: "document",
      retryable: false,
      requestId: "erp-request-1",
      correlationId: "session-1",
      notification,
    })
    let attempts = 0
    const cache: TelegramAssistanceCache = {
      get: async () => stored,
      set: async () => "OK",
      eval: async (_script, _keyCount, _key, expectedRaw, nextRaw, _ttl) => {
        attempts++
        if (attempts === 1) {
          stored = JSON.stringify({
            ...JSON.parse(stored),
            notification: { ...notification, deliveryId: "delivery-2" },
          })
          return 0
        }
        if (stored !== expectedRaw) return 0
        stored = nextRaw
        return 1
      },
    }

    expect(
      await markTelegramNotificationStatus(
        cache,
        "state-key",
        "DELIVERED",
        "delivery-1"
      )
    ).toBe(false)
    expect(JSON.parse(stored).notification.deliveryId).toBe("delivery-2")
  })
})
