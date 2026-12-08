import type { IJob } from "@/package/queue/domain"

const chatId = process.env.TELEGRAM_CHAT_ID

const telegramToken = process.env.TELEGRAM_BOT_TOKEN

export async function sendTelegramChatMessage(
  targetChatId: string,
  message: string
): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN || telegramToken
  if (!token || !targetChatId) {
    return
  }

  const url = `https://api.telegram.org/bot${token}/sendMessage`

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        chat_id: targetChatId,
        text: message,
      }),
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
  if (!chatId) return
  await sendTelegramChatMessage(chatId, message)
}

export class TelegramNotificationJob implements IJob {
  async handle(args: any): Promise<void> {
    await TelegramSendMessage(args.message)
  }
}
