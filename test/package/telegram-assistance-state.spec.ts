import { describe, expect, it } from "bun:test"
import { retireTelegramAssistanceStateV3 } from "../../scripts/migrate-telegram-assistance-state-v3"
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

  it("rejects the retired Redis v3 envelope", () => {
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
    ).toBeUndefined()
  })

  it("updates notification state only for a valid cached envelope", async () => {
    let stored = JSON.stringify({
      version: 4,
      kind: "FAILURE",
      generationStatus: "TERMINAL",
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

  it("retires legacy Redis keys through the explicit idempotent migration", async () => {
    const scan = async () =>
      ["0", ["telegram:assistance:state:v3:church:user:session"]] as const
    const del = async (...keys: string[]) => keys.length

    await expect(retireTelegramAssistanceStateV3({ scan, del })).resolves.toBe(
      1
    )
  })
})
