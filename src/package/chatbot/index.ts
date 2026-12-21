export * from "./GenerateTelegramConnectToken"
export * from "./LinkTelegramAccount"
export * from "./TelegramLinkCache"
export * from "./localization/TelegramLinkReply.localization"
export { TelegramChatBotService } from "./services/ChatBot.service"
export { TelegramReceiptStorage } from "./services/TelegramReceiptStorage"
export {
  TelegramPurchaseRegistration,
  TelegramPurchaseRegistrationError,
} from "./services/TelegramPurchaseRegistration"
export {
  TelegramExpenseRegistration,
  TelegramExpenseRegistrationError,
  deterministicTelegramExpenseFinancialRecordId,
} from "./services/TelegramExpenseRegistration"

import type { IJob } from "@/package/queue/domain"
import { Logger } from "@/Shared/adapter"
import { TelegramChatBotService } from "@/package/chatbot/services/ChatBot.service"

export class TelegramNotificationJob
  extends TelegramChatBotService
  implements IJob
{
  private logger = Logger(TelegramNotificationJob.name)

  async handle(args: TelegramNotificationPayload): Promise<void> {
    const chatId = process.env.TELEGRAM_CHAT_ID
    if (!chatId) {
      this.logger.info(
        "TELEGRAM_CHAT_ID is not configured; Telegram message was not sent"
      )
      return
    }

    await this.sendTelegramMessage(chatId, args.message)
  }
}

export type TelegramNotificationPayload = {
  message: string
}
