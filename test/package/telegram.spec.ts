import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "bun:test"
import { TelegramChatBotService } from "@/package/chatbot/services/ChatBot.service"
import { getTelegramMainMenuOptions } from "@/package/chatbot/localization/TelegramLinkReply.localization"
import { MAX_ATTACHMENT_BYTES } from "@/package/chatbot/types/TelegramFlow.type"

const ORIGINAL_TOKEN = process.env.TELEGRAM_BOT_TOKEN

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46])
const PDF = Buffer.from("%PDF-1.4\n")

const sendMessageResponse = () =>
  new Response('{"ok":true,"result":{}}', { status: 200 })

const getFileResponse = (filePath: string, fileSize?: number) =>
  new Response(
    JSON.stringify({
      ok: true,
      result: { file_path: filePath, file_size: fileSize },
    }),
    { status: 200 }
  )

describe("TelegramChatBotService", () => {
  let fetchMock: ReturnType<typeof jest.spyOn>

  const sentBody = () => {
    const call = fetchMock.mock.calls.at(-1)!
    return JSON.parse(String(call[1]!.body))
  }

  beforeEach(() => {
    process.env.TELEGRAM_BOT_TOKEN = "test-token"
    fetchMock = jest.spyOn(globalThis, "fetch")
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

  it("sends the main menu as rows of keyboard buttons accepted by the Telegram API", async () => {
    fetchMock.mockResolvedValueOnce(sendMessageResponse())

    await new TelegramChatBotService().sendMainMenu({
      message: "hello",
      chatId: "123",
      lang: "pt-BR",
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url] = fetchMock.mock.calls[0]!
    expect(String(url)).toBe(
      "https://api.telegram.org/bottest-token/sendMessage"
    )
    expect(sentBody()).toMatchObject({
      chat_id: "123",
      text: "hello",
      reply_markup: {
        keyboard: getTelegramMainMenuOptions("pt-BR").options.map((option) => [
          { text: option.text },
        ]),
        resize_keyboard: true,
        is_persistent: true,
        one_time_keyboard: false,
      },
    })
  })

  it("sends option buttons as an inline keyboard", async () => {
    fetchMock.mockResolvedValueOnce(sendMessageResponse())
    const callback = "f:session:0:2"

    await new TelegramChatBotService().sendOptions("123", "pick one", [
      [{ text: "Cost center", callback_data: callback }],
    ])

    expect(sentBody()).toEqual({
      chat_id: "123",
      text: "pick one",
      reply_markup: {
        inline_keyboard: [[{ text: "Cost center", callback_data: callback }]],
      },
    })
  })

  it("does not call Telegram for an empty chat id", async () => {
    await new TelegramChatBotService().sendTelegramMessage("", "hello")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("downloads an attachment and returns its verified base64 content", async () => {
    fetchMock
      .mockResolvedValueOnce(
        getFileResponse("photos/file_1.jpg", JPEG.byteLength)
      )
      .mockResolvedValueOnce(new Response(JPEG, { status: 200 }))

    const result = await new TelegramChatBotService().downloadFile({
      fileId: "file-1",
      mimeType: "image/jpeg",
      messageId: 1,
    })

    expect(result).toEqual({
      mimeType: "image/jpeg",
      data: JPEG.toString("base64"),
    })
    const [getFileCall, downloadCall] = fetchMock.mock.calls
    expect(String(getFileCall![0])).toBe(
      "https://api.telegram.org/bottest-token/getFile"
    )
    expect(String(downloadCall![0])).toBe(
      "https://api.telegram.org/file/bottest-token/photos/file_1.jpg"
    )
  })

  it("rejects a file whose bytes do not match its declared MIME type", async () => {
    fetchMock
      .mockResolvedValueOnce(getFileResponse("documents/file_1.pdf"))
      .mockResolvedValueOnce(new Response(PDF, { status: 200 }))

    await expect(
      new TelegramChatBotService().downloadFile({
        fileId: "file-1",
        mimeType: "image/png",
        messageId: 1,
      })
    ).rejects.toThrow("Unsupported Telegram attachment")
  })

  it("rejects a Telegram file path with traversal segments without downloading", async () => {
    fetchMock.mockResolvedValueOnce(getFileResponse("../secret"))

    await expect(
      new TelegramChatBotService().downloadFile({
        fileId: "file-1",
        mimeType: "image/jpeg",
        messageId: 1,
      })
    ).rejects.toThrow("unavailable or too large")
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("rejects files declared larger than the per-file limit", async () => {
    fetchMock.mockResolvedValueOnce(
      getFileResponse("photos/file_1.jpg", MAX_ATTACHMENT_BYTES + 1)
    )

    await expect(
      new TelegramChatBotService().downloadFile({
        fileId: "file-1",
        mimeType: "image/jpeg",
        messageId: 1,
      })
    ).rejects.toThrow("unavailable or too large")
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("rejects downloads that exceed the per-file limit while streaming", async () => {
    fetchMock
      .mockResolvedValueOnce(getFileResponse("photos/file_1.jpg"))
      .mockResolvedValueOnce(
        new Response(new Uint8Array(MAX_ATTACHMENT_BYTES + 1), { status: 200 })
      )

    await expect(
      new TelegramChatBotService().downloadFile({
        fileId: "file-1",
        mimeType: "image/jpeg",
        messageId: 1,
      })
    ).rejects.toThrow("too large")
  })

  it("rejects when the bot token is not configured", async () => {
    delete process.env.TELEGRAM_BOT_TOKEN

    await expect(
      new TelegramChatBotService().sendTelegramMessage("123", "hello")
    ).rejects.toThrow("not configured")
  })
})
