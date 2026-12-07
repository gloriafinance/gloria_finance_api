import { DomainException } from "@/Shared/domain"

export class TelegramAlreadyConnected extends DomainException {
  name = "TELEGRAM_BOT_ALREADY_CONNECTED"
  message = "This user is already connected to the Gloria Finance Telegram bot."
}
