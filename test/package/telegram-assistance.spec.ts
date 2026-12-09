import { describe, expect, it, jest } from "bun:test"
import type Redis from "ioredis"
import {
  TelegramAssistanceJob,
  type TelegramAssistanceDependencies,
} from "@/package/telegram/jobs/TelegramAssistance.job"
import { telegramFlowText } from "@/package/telegram/localization/TelegramFlow.localization"
import type {
  CatalogStep,
  TelegramSession,
} from "@/package/telegram/types/TelegramFlow.type"

const RESULT_KEY =
  "telegram:assistance:result:church-1:user-1:session-1"

const session = (
  overrides: Partial<TelegramSession> = {}
): TelegramSession => ({
  churchId: "church-1",
  userId: "user-1",
  chatId: "100",
  telegramUserId: "100",
  sessionId: "session-1",
  action: "REGISTER_PURCHASE",
  lang: "es",
  stepIndex: 3,
  revision: 3,
  page: 0,
  options: [],
  ready: true,
  data: {
    costCenterId: "cost-1",
    availabilityAccountId: "account-1",
    attachments: [{ fileId: "file-1", mimeType: "image/jpeg", messageId: 5 }],
  },
  ...overrides,
})

const catalogIds: Record<CatalogStep, string> = {
  COST_CENTER: "cost-1",
  AVAILABILITY_ACCOUNT: "account-1",
  FINANCIAL_CONCEPT: "concept-1",
}

function fixture(
  options: {
    allowed?: boolean
    catalogIds?: Partial<Record<CatalogStep, string>>
    cached?: string | null
  } = {}
) {
  const messages: string[] = []
  const ids = { ...catalogIds, ...options.catalogIds }
  const downloadFile = jest.fn(async () => ({
    mimeType: "image/jpeg",
    data: "BASE64",
  }))
  const generate = jest.fn(async () => ({ payload: { amount: 10 } }))
  const cache = {
    get: jest.fn(async () => options.cached ?? null),
    set: jest.fn(async () => "OK"),
  }
  const isFinalAttempt = jest.fn(async () => false)
  const can = jest.fn(async () => options.allowed ?? true)

  const deps = {
    bot: {
      sendTelegramMessage: jest.fn(async (_chatId: string, message: string) => {
        messages.push(message)
      }),
      downloadFile,
    },
    access: { resolve: jest.fn(async () => undefined), can },
    catalogs: {
      list: jest.fn(async (_churchId: string, _action: string, step: CatalogStep) => [
        { id: ids[step], label: step },
      ]),
    },
    assistance: { generate },
    cache: cache as unknown as Pick<Redis, "get" | "set">,
    isFinalAttempt,
  }

  return {
    job: new TelegramAssistanceJob(
      deps as unknown as Partial<TelegramAssistanceDependencies>
    ),
    messages,
    downloadFile,
    generate,
    cache,
    can,
    isFinalAttempt,
  }
}

describe("TelegramAssistanceJob", () => {
  it("downloads the attachments and sends one Assistance request", async () => {
    const f = fixture()

    await f.job.handle(session())

    expect(f.downloadFile).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: "file-1" })
    )
    expect(f.generate).toHaveBeenCalledWith({
      requestId: "session-1",
      action: "REGISTER_PURCHASE",
      churchId: "church-1",
      userId: "user-1",
      costCenterId: "cost-1",
      availabilityAccountId: "account-1",
      financialConceptId: undefined,
      attachments: [{ mimeType: "image/jpeg", data: "BASE64" }],
    })
    expect(f.cache.set).toHaveBeenCalledWith(
      RESULT_KEY,
      JSON.stringify({ payload: { amount: 10 } }),
      "EX",
      172800
    )
    expect(f.messages.at(-1)).toBe(telegramFlowText("es").generated)
  })

  it("reuses a stored result without calling Assistance again", async () => {
    const f = fixture({ cached: JSON.stringify({ payload: {} }) })

    await f.job.handle(session())

    expect(f.generate).not.toHaveBeenCalled()
    expect(f.downloadFile).not.toHaveBeenCalled()
    expect(f.cache.set).not.toHaveBeenCalled()
    expect(f.messages.at(-1)).toBe(telegramFlowText("es").generated)
  })

  it("rejects the operation when the permission was revoked", async () => {
    const f = fixture({ allowed: false })

    await f.job.handle(session())

    expect(f.generate).not.toHaveBeenCalled()
    expect(f.messages.at(-1)).toBe(telegramFlowText("es").rejected)
  })

  it("rejects the operation when a selected catalog entry is no longer active", async () => {
    const f = fixture({ catalogIds: { COST_CENTER: "other" } })

    await f.job.handle(session())

    expect(f.generate).not.toHaveBeenCalled()
    expect(f.messages.at(-1)).toBe(telegramFlowText("es").rejected)
  })

  it("fails an incomplete queued session before calling any dependency", async () => {
    const f = fixture()

    await expect(f.job.handle(session({ ready: false }))).rejects.toThrow(
      "Incomplete Telegram assistance job"
    )
    expect(f.downloadFile).not.toHaveBeenCalled()
    expect(f.generate).not.toHaveBeenCalled()
  })

  it("rethrows the processing error without notifying before the final attempt", async () => {
    const f = fixture()
    f.generate.mockRejectedValueOnce(new Error("Assistance down"))

    await expect(f.job.handle(session())).rejects.toThrow("Assistance down")
    expect(f.messages).toHaveLength(0)
  })

  it("notifies once on the final failed attempt", async () => {
    const f = fixture()
    f.generate.mockRejectedValueOnce(new Error("Assistance down"))
    f.isFinalAttempt.mockResolvedValueOnce(true)

    await expect(f.job.handle(session())).rejects.toThrow("Assistance down")
    expect(f.messages).toEqual([telegramFlowText("es").failed])
  })

  it("does not notify a user whose permission was revoked during processing", async () => {
    const f = fixture()
    f.can.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    f.generate.mockRejectedValueOnce(new Error("Assistance down"))
    f.isFinalAttempt.mockResolvedValueOnce(true)

    await expect(f.job.handle(session())).rejects.toThrow("Assistance down")
    expect(f.messages).toHaveLength(0)
  })
})
