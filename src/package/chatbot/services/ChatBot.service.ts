import { getTelegramMainMenuOptions } from "../localization/TelegramLinkReply.localization"
import {
  MAX_ATTACHMENT_BYTES,
  type TelegramAttachment,
} from "../types/TelegramFlow.type"

type Button = { text: string; callback_data: string }
export type InlineKeyboard = Button[][]
type TelegramResponse<T> = { ok: boolean; result?: T }

export class TelegramChatBotService {
  private async request<T>(method: string, body: object): Promise<T> {
    const token = process.env.TELEGRAM_BOT_TOKEN
    if (!token) throw new Error("Telegram bot token is not configured")
    let response: Response
    try {
      response = await fetch(
        "https://api.telegram.org/bot" + token + "/" + method,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(5000),
        }
      )
    } catch {
      // Do not propagate fetch errors containing the bot token in a URL.
      throw new Error("Telegram " + method + " request failed")
    }
    if (!response.ok)
      throw new Error("Telegram " + method + " HTTP " + response.status)
    const result = (await response.json()) as TelegramResponse<T>
    if (!result.ok) throw new Error("Telegram " + method + " rejected request")
    return result.result as T
  }

  async sendMainMenu(params: {
    message: string
    chatId: string
    lang: string
  }): Promise<void> {
    const { message, chatId, lang } = params
    const { options } = getTelegramMainMenuOptions(lang)
    await this.request("sendMessage", {
      chat_id: chatId,
      text: message,
      reply_markup: {
        keyboard: options.map((option) => [{ text: option.text }]),
        resize_keyboard: true,
        is_persistent: true,
        one_time_keyboard: false,
      },
    })
  }

  async sendTelegramMessage(
    targetChatId: string,
    message: string
  ): Promise<void> {
    if (!targetChatId) return
    await this.request("sendMessage", { chat_id: targetChatId, text: message })
  }

  async sendOptions(
    chatId: string,
    text: string,
    keyboard: InlineKeyboard
  ): Promise<void> {
    await this.request("sendMessage", {
      chat_id: chatId,
      text,
      reply_markup: { inline_keyboard: keyboard },
    })
  }

  async editMessageReplyMarkup(
    chatId: string,
    messageId: number,
    keyboard?: InlineKeyboard
  ): Promise<void> {
    await this.request("editMessageReplyMarkup", {
      chat_id: chatId,
      message_id: messageId,
      reply_markup: { inline_keyboard: keyboard ?? [] },
    })
  }

  async answerCallbackQuery(id: string): Promise<void> {
    await this.request("answerCallbackQuery", { callback_query_id: id })
  }

  async downloadFile(
    file: TelegramAttachment
  ): Promise<{ mimeType: string; data: string }> {
    const token = process.env.TELEGRAM_BOT_TOKEN
    const info = await this.request<{ file_path?: string; file_size?: number }>(
      "getFile",
      {
        file_id: file.fileId,
      }
    )
    if (
      !token ||
      !info?.file_path ||
      (info.file_size ?? 0) > MAX_ATTACHMENT_BYTES ||
      !/^[a-zA-Z0-9_./-]+$/.test(info.file_path) ||
      info.file_path.startsWith("/") ||
      info.file_path.split("/").includes("..")
    ) {
      throw new Error("Telegram attachment unavailable or too large")
    }
    let response: Response
    try {
      response = await fetch(
        "https://api.telegram.org/file/bot" + token + "/" + info.file_path,
        {
          signal: AbortSignal.timeout(15_000),
        }
      )
    } catch {
      throw new Error("Telegram attachment download failed")
    }
    if (!response.ok || !response.body)
      throw new Error("Telegram attachment download rejected")
    if (
      Number(response.headers.get("content-length") ?? 0) > MAX_ATTACHMENT_BYTES
    ) {
      await response.body.cancel()
      throw new Error("Telegram attachment too large")
    }

    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > MAX_ATTACHMENT_BYTES)
          throw new Error("Telegram attachment too large")
        chunks.push(value)
      }
    } catch {
      await reader.cancel().catch(() => undefined)
      throw new Error("Telegram attachment download incomplete or too large")
    } finally {
      reader.releaseLock()
    }
    const buffer = Buffer.concat(chunks)
    const mimeType = buffer
      .subarray(0, 3)
      .equals(Buffer.from([0xff, 0xd8, 0xff]))
      ? "image/jpeg"
      : buffer
            .subarray(0, 8)
            .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        ? "image/png"
        : undefined
    if (!mimeType || mimeType !== file.mimeType)
      throw new Error("Unsupported Telegram attachment")
    return { mimeType, data: buffer.toString("base64") }
  }
}
