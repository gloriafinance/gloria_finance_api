import type {
  IAvailabilityAccountRepository,
  IFinancialConfigurationRepository,
} from "@/FinanceConfig/domain"
import {
  AvailabilityAccountMongoRepository,
  FinancialConfigurationMongoRepository,
} from "@/FinanceConfig/infrastructure/presistence"
import {
  getTelegramReplyCatalog,
  getTelegramMainMenuOptions,
} from "@/package/telegram"

const telegramRequest = async (body: string) => {
  const token = process.env.TELEGRAM_BOT_TOKEN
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

export class TelegramChatBotService {
  async userMessage(params: { message: string; lang: string; chatId: string }) {
    const { message, lang, chatId } = params
    const catalogOptions = getTelegramMainMenuOptions(lang)

    if (catalogOptions.options[0] === message) {
      await this.sendTelegramMessage(chatId, "Construction")
    }

    const catalog = getTelegramReplyCatalog(lang)
    await this.sendTelegramMessage(chatId, catalog.status.OPTION_NOT_RECOGNIZED)
  }

  async sendMainMenu(params: {
    message: string
    chatId: string
    lang: string
  }) {
    const { message, chatId, lang } = params
    const catalogOptions = getTelegramMainMenuOptions(lang)

    const payload = {
      chat_id: chatId,
      text: message,
      reply_markup: {
        keyboard: [catalogOptions.options.map((option) => ({ text: option }))],
        resize_keyboard: true,
        is_persistent: true,
        one_time_keyboard: false,
      },
    }

    await this.sendTelegramMessage(chatId, JSON.stringify(payload))
  }

  async sendTelegramMessage(
    targetChatId: string,
    message: string
  ): Promise<void> {
    const token = process.env.TELEGRAM_BOT_TOKEN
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
}
