import { TelegramController } from "@/Webhook/infrastructure/http/controllers/Telegram.controller"
import { HttpStatus } from "@/Shared/domain"

describe("TelegramController webhook", () => {
  const buildRes = () => {
    const res = {
      status: jest.fn(),
      send: jest.fn(),
    }
    res.status.mockReturnValue(res)
    return res
  }

  it("rejects requests with an invalid webhook secret", async () => {
    const executeMock = jest.fn()
    const sendReplyMock = jest.fn()
    const controller = new TelegramController(
      { execute: executeMock },
      sendReplyMock,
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
    expect(sendReplyMock).not.toHaveBeenCalled()
  })

  it("rejects requests when the webhook secret is not configured", async () => {
    const executeMock = jest.fn()
    const sendReplyMock = jest.fn()
    const controller = new TelegramController(
      { execute: executeMock },
      sendReplyMock,
      ""
    )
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
    expect(sendReplyMock).not.toHaveBeenCalled()
  })

  it("processes /start <token> when secret matches and replies to chatId", async () => {
    const executeMock = jest.fn().mockResolvedValue("LINKED")
    const sendReplyMock = jest.fn().mockResolvedValue(undefined)
    const controller = new TelegramController(
      { execute: executeMock },
      sendReplyMock,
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
    expect(sendReplyMock).toHaveBeenCalledWith(
      "987654321",
      expect.stringContaining("Conta vinculada")
    )
    expect(res.status).toHaveBeenCalledWith(HttpStatus.OK)
    expect(res.send).toHaveBeenCalledWith({ ok: true, status: "LINKED" })
  })

  it("acknowledges non-/start updates with 200 OK without linking", async () => {
    const executeMock = jest.fn()
    const sendReplyMock = jest.fn()
    const controller = new TelegramController(
      { execute: executeMock },
      sendReplyMock,
      "super-secret"
    )
    const res = buildRes()

    await controller.telegram(
      {
        update_id: 2,
        message: {
          from: { id: 987654321 },
          chat: { id: 987654321 },
          text: "Hola",
        },
      },
      {
        headers: { "x-telegram-bot-api-secret-token": "super-secret" },
      } as any,
      res as any
    )

    expect(executeMock).not.toHaveBeenCalled()
    expect(sendReplyMock).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(HttpStatus.OK)
  })

  it("ignores /start commands sent in group chats", async () => {
    const executeMock = jest.fn()
    const sendReplyMock = jest.fn()
    const controller = new TelegramController(
      { execute: executeMock },
      sendReplyMock,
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
    expect(sendReplyMock).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(HttpStatus.OK)
    expect(res.send).toHaveBeenCalledWith({ ok: true })
  })
})
