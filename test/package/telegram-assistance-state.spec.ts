import { describe, expect, it } from "bun:test"
import {
  markTelegramNotificationStatus,
  parseTelegramAssistanceState,
  persistTelegramResolvedSelection,
  type TelegramAssistanceCache,
} from "@/package/chatbot/services/TelegramAssistanceState"
import { validateGloriaAssistanceResponse } from "@/package/chatbot/services/GloriaAssistance.client"
import type { TelegramPendingOperation } from "@/package/chatbot/types/TelegramPendingOperation.type"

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

const incomeResult = {
  requestId: "ai-1",
  operationType: "INCOME" as const,
  status: "VALID" as const,
  issues: [],
  financialConcept: {
    status: "UNDEFINED" as const,
    financialConceptId: null,
  },
}

const incomePendingOperation = (): TelegramPendingOperation =>
  ({
    sessionId: "session-1",
    requestId: "ai-1",
    operationType: "INCOME",
    churchId: "church-1",
    userId: "user-1",
    chatId: "100",
    telegramUserId: "100",
    country: "BR",
    incomeMode: "CASH",
    receivedAmount: "200.00",
    receivedDate: "2026-01-10",
    availabilityAccountId: "account-1",
    description: "Oferta",
    attachments: [],
    assistanceResponse: incomeResult,
    options: [
      { id: "c-1", label: "Oferta" },
      { id: "c-2", label: "Diezmo" },
    ],
    status: "PENDING",
    revision: 0,
    page: 0,
    createdAt: 1,
    expiresAt: 172800001,
  }) as TelegramPendingOperation

const buildIncomeState = (
  pending: TelegramPendingOperation = incomePendingOperation()
) => ({
  version: 4,
  kind: "SUCCESS",
  result: pending.assistanceResponse,
  incomeSessionKey: "income-session-key",
  financialConcepts: pending.options.map((option) => ({
    financialConceptId: option.id,
    name: option.label,
  })),
  pendingOperation: pending,
  notification: {
    ...notification,
    action: "INCOME",
    sessionId: pending.sessionId,
    correlationId: pending.sessionId,
    deliveryId: pending.requestId,
    deliveryType: "MANUAL_CONCEPT_PROMPT",
    message: "Selecciona un concepto",
  },
})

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
  it("parses only valid RESOLVED INCOME selection evidence", () => {
    const pending = incomePendingOperation()
    const resolved = {
      ...pending,
      status: "RESOLVED" as const,
      selectedFinancialConcept: { id: "c-1", name: "Oferta" },
    }
    const state = buildIncomeState(pending)

    expect(
      parseTelegramAssistanceState({
        ...state,
        pendingOperation: resolved,
      })
    ).toMatchObject({
      kind: "SUCCESS",
      pendingOperation: {
        status: "RESOLVED",
        selectedFinancialConcept: { id: "c-1", name: "Oferta" },
      },
    })

    for (const invalid of [
      { ...resolved, selectedFinancialConcept: undefined },
      {
        ...resolved,
        selectedFinancialConcept: { id: "c-999", name: "Fantasma" },
      },
      { ...pending, selectedFinancialConcept: { id: "c-1", name: "Oferta" } },
      { ...resolved, operationType: "PURCHASE", costCenterId: "cost-1" },
    ]) {
      expect(
        parseTelegramAssistanceState({
          ...state,
          pendingOperation: invalid,
        })
      ).toBeUndefined()
    }

    expect(
      parseTelegramAssistanceState({
        ...state,
        pendingOperation: resolved,
        financialConcepts: [{ financialConceptId: "c-2", name: "Diezmo" }],
      })
    ).toBeUndefined()
  })

  it("persists RESOLVED INCOME selection evidence with CAS preserving result and catalog", async () => {
    const pending = incomePendingOperation()
    const original = buildIncomeState(pending)
    let stored = JSON.stringify(original)
    const evalCalls: Array<[string, string]> = []
    const cache: TelegramAssistanceCache = {
      get: async () => stored,
      set: async (_key, value) => {
        stored = value
        return "OK"
      },
      eval: async (_script, _keyCount, _key, expectedRaw, nextRaw, _ttl) => {
        evalCalls.push([expectedRaw, nextRaw])
        if (stored !== expectedRaw) return 0
        stored = nextRaw
        return 1
      },
    }
    const operation: TelegramPendingOperation = {
      ...pending,
      status: "RESOLVED",
      selectedFinancialConcept: { id: "c-1", name: "Oferta" },
      revision: 1,
      page: 0,
      updatedAt: 123,
    }

    await persistTelegramResolvedSelection(cache, "state-key", operation)

    expect(evalCalls).toHaveLength(1)
    expect(evalCalls[0]![0]).toBe(JSON.stringify(original))
    const persisted = JSON.parse(stored)
    expect(persisted.pendingOperation).toMatchObject({
      status: "RESOLVED",
      selectedFinancialConcept: { id: "c-1", name: "Oferta" },
      revision: 1,
      updatedAt: 123,
    })
    expect(persisted.result).toEqual(incomeResult)
    expect(persisted.financialConcepts).toEqual(original.financialConcepts)
    expect(persisted.notification).toEqual(original.notification)
  })

  it("accepts a reordered or reduced current catalog without replacing the original evidence", async () => {
    const originalOptions = [
      { id: "c-a", label: "A" },
      { id: "c-b", label: "B" },
      { id: "c-c", label: "C" },
    ]
    const pending = {
      ...incomePendingOperation(),
      options: originalOptions,
    }
    const original = buildIncomeState(pending)
    let stored = JSON.stringify(original)
    const cache: TelegramAssistanceCache = {
      get: async () => stored,
      set: async (_key, value) => {
        stored = value
        return "OK"
      },
      eval: async (_script, _keyCount, _key, expectedRaw, nextRaw) => {
        if (stored !== expectedRaw) return 0
        stored = nextRaw
        return 1
      },
    }

    await persistTelegramResolvedSelection(cache, "state-key", {
      ...pending,
      options: [originalOptions[2]!, originalOptions[0]!],
      status: "RESOLVED",
      selectedFinancialConcept: { id: "c-a", name: "A" },
    })

    const persisted = JSON.parse(stored)
    expect(persisted.financialConcepts).toEqual(original.financialConcepts)
    expect(persisted.pendingOperation.options).toEqual(originalOptions)
    expect(persisted.pendingOperation.selectedFinancialConcept).toEqual({
      id: "c-a",
      name: "A",
    })
  })

  it("rejects foreign, duplicated, or unselected current options", async () => {
    const originalOptions = [
      { id: "c-a", label: "A" },
      { id: "c-b", label: "B" },
      { id: "c-c", label: "C" },
    ]
    const pending = {
      ...incomePendingOperation(),
      options: originalOptions,
    }
    const cache: TelegramAssistanceCache = {
      get: async () => JSON.stringify(buildIncomeState(pending)),
      set: async () => "OK",
      eval: async () => 0,
    }
    const invalidOperations = [
      {
        options: [
          { id: "c-a", label: "A" },
          { id: "foreign", label: "X" },
        ],
        selectedFinancialConcept: { id: "c-a", name: "A" },
      },
      {
        options: [
          { id: "c-a", label: "A" },
          { id: "c-a", label: "A duplicate" },
        ],
        selectedFinancialConcept: { id: "c-a", name: "A" },
      },
      {
        options: [{ id: "c-a", label: "A" }],
        selectedFinancialConcept: { id: "c-b", name: "B" },
      },
      {
        options: [
          { id: "c-a", label: "A" },
          { id: "c-b", label: "B" },
        ],
        selectedFinancialConcept: { id: "foreign", name: "X" },
      },
    ]

    for (const invalid of invalidOperations) {
      await expect(
        persistTelegramResolvedSelection(cache, "state-key", {
          ...pending,
          ...invalid,
          status: "RESOLVED",
        })
      ).rejects.toThrow("original catalog")
    }
  })

  it("retries a bounded selection evidence CAS loss and rejects inconsistent evidence without writing", async () => {
    const pending = incomePendingOperation()
    let stored = JSON.stringify(buildIncomeState(pending))
    let attempts = 0
    const cache: TelegramAssistanceCache = {
      get: async () => stored,
      set: async () => "OK",
      eval: async (_script, _keyCount, _key, expectedRaw, nextRaw, _ttl) => {
        attempts++
        if (attempts === 1) return 0
        if (stored !== expectedRaw) return 0
        stored = nextRaw
        return 1
      },
    }
    const operation: TelegramPendingOperation = {
      ...pending,
      status: "RESOLVED",
      selectedFinancialConcept: { id: "c-1", name: "Oferta" },
    }

    await persistTelegramResolvedSelection(cache, "state-key", operation)
    expect(attempts).toBe(2)
    expect(JSON.parse(stored).pendingOperation.status).toBe("RESOLVED")

    const beforeInvalid = stored
    for (const invalid of [
      {
        ...operation,
        selectedFinancialConcept: { id: "c-999", name: "Fantasma" },
      },
      { ...operation, memberId: "other-member" },
      { ...operation, incomeMode: "BANK" as const },
    ]) {
      await expect(
        persistTelegramResolvedSelection(
          cache,
          "state-key",
          invalid as TelegramPendingOperation
        )
      ).rejects.toThrow()
      expect(stored).toBe(beforeInvalid)
    }
  })

  it("never changes an already RESOLVED selection and rejects CAS exhaustion", async () => {
    const pending = incomePendingOperation()
    const resolved = {
      ...pending,
      status: "RESOLVED" as const,
      selectedFinancialConcept: { id: "c-1", name: "Oferta" },
      revision: 1,
    }
    let stored = JSON.stringify(
      buildIncomeState(resolved as TelegramPendingOperation)
    )
    let evalCalls = 0
    const cache: TelegramAssistanceCache = {
      get: async () => stored,
      set: async () => "OK",
      eval: async (_script, _keyCount, _key, expectedRaw, nextRaw, _ttl) => {
        evalCalls++
        if (stored !== expectedRaw) return 0
        stored = nextRaw
        return 1
      },
    }

    await expect(
      persistTelegramResolvedSelection(cache, "state-key", {
        ...resolved,
        selectedFinancialConcept: { id: "c-2", name: "Diezmo" },
      } as TelegramPendingOperation)
    ).rejects.toThrow("cannot be changed")
    expect(evalCalls).toBe(0)

    await expect(
      persistTelegramResolvedSelection(cache, "state-key", {
        ...resolved,
        selectedFinancialConcept: { id: "c-1", name: "Oferta" },
      } as TelegramPendingOperation)
    ).resolves.toBeUndefined()

    stored = JSON.stringify(buildIncomeState(pending))
    let exhaustAttempts = 0
    const conflictCache: TelegramAssistanceCache = {
      get: async () => stored,
      set: async () => "OK",
      eval: async () => {
        exhaustAttempts++
        return 0
      },
    }
    await expect(
      persistTelegramResolvedSelection(conflictCache, "state-key", {
        ...pending,
        status: "RESOLVED",
        selectedFinancialConcept: { id: "c-1", name: "Oferta" },
      } as TelegramPendingOperation)
    ).rejects.toThrow("could not be persisted")
    expect(exhaustAttempts).toBe(3)
  })
})
