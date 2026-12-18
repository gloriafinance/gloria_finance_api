import { describe, expect, it } from "bun:test"
import {
  markTelegramNotificationStatus,
  parseTelegramAssistanceState,
  type TelegramAssistanceCache,
} from "@/package/chatbot/services/TelegramAssistanceState"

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
    let stored = JSON.stringify({
      version: 4,
      kind: "FAILURE",
      failureCategory: "document",
      retryable: false,
      requestId: "erp-request-1",
      correlationId: "session-1",
      notification,
    })
    const cache: TelegramAssistanceCache = {
      get: async () => stored,
      set: async (_key, value) => {
        stored = value
        return "OK"
      },
      eval: async (
        _script,
        _keyCount,
        _key,
        expectedDeliveryId,
        status,
        updatedAt
      ) => {
        const state = JSON.parse(stored)
        if (state.notification.deliveryId !== expectedDeliveryId) return 0
        state.notification.status = status
        state.notification.updatedAt = Number(updatedAt)
        stored = JSON.stringify(state)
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
    expect(JSON.parse(stored).notification.status).toBe("DELIVERED")
  })
})
