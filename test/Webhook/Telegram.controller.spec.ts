import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "bun:test"
import { TelegramController } from "@/Webhook/infrastructure/http/controllers/Telegram.controller"
import { HttpStatus } from "@/Shared/domain"
import {
  getTelegramReplyCatalog,
  getTelegramMainMenuOptions,
} from "@/package/chatbot/localization/TelegramLinkReply.localization"

const ORIGINAL_TOKEN = process.env.TELEGRAM_BOT_TOKEN

describe("TelegramController webhook", () => {
  const buildRes = () => {
    const res = {
      status: jest.fn(),
      send: jest.fn(),
    }
    res.status.mockReturnValue(res)
    return res
  }

  let fetchMock: ReturnType<typeof jest.spyOn>

  const sentBody = () => {
    const call = fetchMock.mock.calls.at(-1)!
    return JSON.parse(String(call[1]!.body))
  }

  beforeEach(() => {
    jest.clearAllMocks()
    // The controller sends through the real Telegram package; intercepting
    // fetch keeps the test at the HTTP boundary without mocking modules.
    process.env.TELEGRAM_BOT_TOKEN = "test-token"
    fetchMock = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response('{"ok":true,"result":{}}', { status: 200 })
      )
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  afterAll(() => {
    if (ORIGINAL_TOKEN === undefined) {
      delete process.env.TELEGRAM_BOT_TOKEN
      return
    }
    process.env.TELEGRAM_BOT_TOKEN = ORIGINAL_TOKEN
  })

  it("rejects requests with an invalid webhook secret", async () => {
    const executeMock = jest.fn()
    const controller = new TelegramController(
      { execute: executeMock },
      "super-secret"
    )
    const res = buildRes()

    await controller.telegram(
      {
        update_id: 1,
        message: {
          from: { id: 987654321 },
          chat: { id: 987654321 },
          text: "/start abc",
        },
      },
      { headers: { "x-telegram-bot-api-secret-token": "wrong" } } as any,
      res as any
    )

    expect(res.status).toHaveBeenCalledWith(HttpStatus.UNAUTHORIZED)
    expect(executeMock).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("rejects requests when the webhook secret is not configured", async () => {
    const executeMock = jest.fn()
    const controller = new TelegramController({ execute: executeMock }, "")
    const res = buildRes()

    await controller.telegram(
      {
        message: {
          from: { id: 987654321 },
          chat: { id: 987654321, type: "private" },
          text: "/start a8f92b-token",
        },
      },
      { headers: {} } as any,
      res as any
    )

    expect(res.status).toHaveBeenCalledWith(HttpStatus.UNAUTHORIZED)
    expect(executeMock).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("processes /start <token> when secret matches and sends the menu", async () => {
    const executeMock = jest
      .fn()
      .mockResolvedValue({ status: "LINKED", lang: "pt-BR" })
    const controller = new TelegramController(
      { execute: executeMock },
      "super-secret"
    )
    const res = buildRes()

    await controller.telegram(
      {
        update_id: 123456789,
        message: {
          message_id: 1,
          from: { id: 987654321, first_name: "Pedro" },
          chat: { id: 987654321, type: "private" },
          text: "/start a8f92b-token",
        },
      },
      {
        headers: { "x-telegram-bot-api-secret-token": "super-secret" },
      } as any,
      res as any
    )

    expect(executeMock).toHaveBeenCalledWith({
      token: "a8f92b-token",
      telegramId: "987654321",
      telegramChatId: "987654321",
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // A linked account receives the confirmation with the localized keyboard.
    const body = sentBody()
    expect(body.text).toContain("Conta vinculada")
    expect(body.chat_id).toBe("987654321")
    expect(body.reply_markup.keyboard).toEqual([
      ...getTelegramMainMenuOptions("pt-BR").options.map((option) => [
        { text: option.text },
      ]),
    ])
    expect(res.status).toHaveBeenCalledWith(HttpStatus.OK)
    expect(res.send).toHaveBeenCalledWith({ ok: true, status: "LINKED" })
  })

  it("replies in Spanish when the token language is es", async () => {
    const executeMock = jest
      .fn()
      .mockResolvedValue({ status: "LINKED", lang: "es" })
    const controller = new TelegramController(
      { execute: executeMock },
      "super-secret"
    )
    const res = buildRes()

    await controller.telegram(
      {
        update_id: 123456790,
        message: {
          message_id: 2,
          from: { id: 987654321, first_name: "Pedro" },
          chat: { id: 987654321, type: "private" },
          text: "/start a8f92b-token",
        },
      },
      {
        headers: { "x-telegram-bot-api-secret-token": "super-secret" },
      } as any,
      res as any
    )

    const body = sentBody()
    expect(body.text).toContain("Cuenta vinculada")
    expect(body.reply_markup.keyboard).toEqual([
      ...getTelegramMainMenuOptions("es").options.map((option) => [
        { text: option.text },
      ]),
    ])
    expect(res.send).toHaveBeenCalledWith({ ok: true, status: "LINKED" })
  })

  it("falls back to Portuguese when the token has no language", async () => {
    const executeMock = jest
      .fn()
      .mockResolvedValue({ status: "INVALID_OR_EXPIRED_TOKEN" })
    const controller = new TelegramController(
      { execute: executeMock },
      "super-secret"
    )
    const res = buildRes()

    await controller.telegram(
      {
        update_id: 123456791,
        message: {
          message_id: 3,
          from: { id: 987654321 },
          chat: { id: 987654321, type: "private" },
          text: "/start expired-token",
        },
      },
      {
        headers: { "x-telegram-bot-api-secret-token": "super-secret" },
      } as any,
      res as any
    )

    const body = sentBody()
    expect(body.text).toBe(
      getTelegramReplyCatalog().status.INVALID_OR_EXPIRED_TOKEN
    )
    expect(body.reply_markup).toBeUndefined()
  })

  it("routes a bare /start to the conversation handler", async () => {
    const flow = { execute: jest.fn().mockResolvedValue(undefined) }
    const controller = new TelegramController(undefined, "super-secret", flow)
    const res = buildRes()

    await controller.telegram(
      {
        update_id: 3,
        message: {
          message_id: 4,
          from: { id: 987654321 },
          chat: { id: 987654321, type: "private" },
          text: "/start",
        },
      },
      {
        headers: { "x-telegram-bot-api-secret-token": "super-secret" },
      } as any,
      res as any
    )

    expect(flow.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: "987654321",
        telegramUserId: "987654321",
      })
    )
    expect(fetchMock).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(HttpStatus.OK)
  })

  it("routes private text updates to the conversation handler without linking", async () => {
    const executeMock = jest.fn()
    const flow = { execute: jest.fn().mockResolvedValue(undefined) }
    const controller = new TelegramController(
      { execute: executeMock },
      "super-secret",
      flow
    )
    const res = buildRes()

    await controller.telegram(
      {
        update_id: 2,
        message: {
          message_id: 3,
          from: { id: 987654321 },
          chat: { id: 987654321, type: "private" },
          text: "Hola",
        },
      },
      {
        headers: { "x-telegram-bot-api-secret-token": "super-secret" },
      } as any,
      res as any
    )

    expect(flow.execute).toHaveBeenCalledWith(
      expect.objectContaining({ text: "Hola" })
    )
    expect(executeMock).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(HttpStatus.OK)
  })

  it("returns a retryable error when the conversation handler fails", async () => {
    const flow = { execute: jest.fn().mockRejectedValue(new Error("busy")) }
    const controller = new TelegramController(undefined, "super-secret", flow)
    const res = buildRes()

    await controller.telegram(
      {
        update_id: 5,
        message: {
          message_id: 6,
          from: { id: 987654321 },
          chat: { id: 987654321, type: "private" },
          text: "Hola",
        },
      },
      {
        headers: { "x-telegram-bot-api-secret-token": "super-secret" },
      } as any,
      res as any
    )

    expect(res.status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR)
  })

  it("routes private photo and callback updates to the conversation handler", async () => {
    const flow = { execute: jest.fn().mockResolvedValue(undefined) }
    const controller = new TelegramController(undefined, "super-secret", flow)
    const req = {
      headers: { "x-telegram-bot-api-secret-token": "super-secret" },
    } as any
    await controller.telegram(
      {
        update_id: 101,
        message: {
          message_id: 12,
          chat: { id: 100, type: "private" },
          from: { id: 100 },
          photo: [{ file_id: "file", width: 900, height: 1200 }],
        },
      },
      req,
      buildRes() as any
    )
    expect(flow.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: "100",
        telegramUserId: "100",
        attachment: expect.objectContaining({ fileId: "file" }),
      })
    )
    await controller.telegram(
      {
        update_id: 102,
        callback_query: {
          id: "cb",
          data: "choice",
          from: { id: 100 },
          message: {
            message_id: 13,
            chat: { id: 100, type: "private" },
            from: { id: 999, is_bot: true },
          },
        },
      },
      req,
      buildRes() as any
    )
    expect(flow.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        telegramUserId: "100",
        callback: { id: "cb", data: "choice" },
      })
    )
  })

  it("ignores /start commands sent in group chats", async () => {
    const executeMock = jest.fn()
    const controller = new TelegramController(
      { execute: executeMock },
      "super-secret"
    )
    const res = buildRes()

    await controller.telegram(
      {
        message: {
          from: { id: 987654321 },
          chat: { id: -123456789, type: "group" },
          text: "/start a8f92b-token",
        },
      },
      {
        headers: { "x-telegram-bot-api-secret-token": "super-secret" },
      } as any,
      res as any
    )

    expect(executeMock).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(HttpStatus.OK)
    expect(res.send).toHaveBeenCalledWith({ ok: true })
  })
})
