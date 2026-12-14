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
  message: "Resultado",
}

describe("TelegramAssistanceState", () => {
  it("parses a success envelope without trusting the cached result type", () => {
    const result = { unexpected: true }

    expect(
      parseTelegramAssistanceState({
        version: 4,
        kind: "SUCCESS",
        generationStatus: "COMPLETED",
        result,
        financialConcepts: [],
        notification,
      })
    ).toEqual({
      version: 4,
      kind: "SUCCESS",
      generationStatus: "COMPLETED",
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

  it("parses failure metadata and rejects invalid optional fields", () => {
    const state = parseTelegramAssistanceState({
      version: 4,
      kind: "FAILURE",
      generationStatus: "RETRYABLE",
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
      generationStatus: "RETRYABLE",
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
        generationStatus: "TERMINAL",
        failureCategory: "timeout",
        retryable: true,
        requestId: "erp-request-1",
        correlationId: "session-1",
        httpStatus: 600,
        notification,
      })
    ).toBeUndefined()
  })

  it("parses the previous Redis version so it can be migrated explicitly", () => {
    expect(
      parseTelegramAssistanceState({
        version: 3,
        kind: "FAILURE",
        failureCategory: "document",
        retryable: false,
        requestId: "erp-request-1",
        correlationId: "session-1",
        notification: { status: "PENDING", updatedAt: 0 },
      })
    ).toMatchObject({ version: 3, kind: "FAILURE" })
  })

  it("updates notification state only for a valid cached envelope", async () => {
    let stored = JSON.stringify({
      version: 3,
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
    }

    const updated = await markTelegramNotificationStatus(
      cache,
      "state-key",
      "DELIVERED"
    )

    expect(updated).toBe(true)
    expect(JSON.parse(stored).notification.status).toBe("DELIVERED")
  })
})
