import type { TelegramCatalogOptions } from "@/package/telegram/localization/TelegramLinkReply.localization.ts"

export * from "./GenerateTelegramConnectToken"
export * from "./LinkTelegramAccount"
export * from "./TelegramLinkCache"
export * from "./localization/TelegramLinkReply.localization"

import type { IJob } from "@/package/queue/domain"

const telegramToken = process.env.TELEGRAM_BOT_TOKEN

export async function menuOptionsTelegramMessage(
  message: string,
  chatId: string,
  options: string[]
): Promise<void> {
  const payload = {
    chat_id: chatId,
    text: message,
    reply_markup: {
      keyboard: [options.map((option) => ({ text: option }))],
      resize_keyboard: true,
      is_persistent: true,
      one_time_keyboard: false,
    },
  }

  await telegramRequest(JSON.stringify(payload))
}

export async function sendTelegramChatMessage(
  targetChatId: string,
  message: string
): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN || telegramToken
  if (!token || !targetChatId) {
    return
  }

  const url = `https://api.telegram.org/bot${token}/sendMessage`

  await telegramRequest(
    JSON.stringify({
      chat_id: targetChatId,
      text: message,
    })
  )
}

const telegramRequest = async (body: string) => {
  const token = process.env.TELEGRAM_BOT_TOKEN || telegramToken
  if (!token) {
    console.error(
      "TELEGRAM_BOT_TOKEN is not configured; Telegram message was not sent"
    )
    return
  }

  const url = `https://api.telegram.org/bot${token}/sendMessage`
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body,
      signal: AbortSignal.timeout(5000),
    })

    if (!response.ok) {
      const errorBody = await response.text()
      throw new Error(errorBody || response.statusText)
    }
  } catch (error: any) {
    console.error("Error al enviar el mensaje:", error?.message || error)
  }
}

const TelegramSendMessage = async (message: string) => {
  const chatId = process.env.TELEGRAM_CHAT_ID
  if (!chatId) return

  await sendTelegramChatMessage(chatId, message)
}

export class TelegramNotificationJob implements IJob {
  async handle(args: any): Promise<void> {
    await TelegramSendMessage(args.message)
  }
}
