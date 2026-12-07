import { Logger } from "@/Shared/adapter"
import type { ICacheService } from "@/Shared/domain"
import { type IUserRepository, User } from "@/SecuritySystem/domain"
import {
  buildTelegramLinkCacheKey,
  type TelegramLinkTokenPayload,
} from "./TelegramLinkCache.ts"

export type LinkTelegramAccountCommand = {
  token: string
  telegramId: string
  telegramChatId: string
}

export type LinkTelegramAccountStatus =
  | "LINKED"
  | "INVALID_OR_EXPIRED_TOKEN"
  | "USER_ALREADY_CONNECTED"
  | "TELEGRAM_ALREADY_LINKED"

export class LinkTelegramAccount {
  private readonly logger = Logger(LinkTelegramAccount.name)

  constructor(
    private readonly userRepository: IUserRepository,
    private readonly cacheService: ICacheService
  ) {}

  async execute(
    command: LinkTelegramAccountCommand
  ): Promise<LinkTelegramAccountStatus> {
    const token = typeof command.token === "string" ? command.token.trim() : ""
    const telegramId =
      typeof command.telegramId === "string" ? command.telegramId.trim() : ""
    const telegramChatId =
      typeof command.telegramChatId === "string"
        ? command.telegramChatId.trim()
        : ""

    if (!token || !telegramId || !telegramChatId) {
      return "INVALID_OR_EXPIRED_TOKEN"
    }

    const cacheKey = buildTelegramLinkCacheKey(token)
    const cachedPayload =
      await this.cacheService.get<TelegramLinkTokenPayload>(cacheKey)

    if (
      !cachedPayload ||
      cachedPayload.token !== token ||
      !cachedPayload.userId ||
      !cachedPayload.churchId
    ) {
      this.logger.info("Telegram webhook received invalid or expired token", {
        telegramId,
        telegramChatId,
      })
      return "INVALID_OR_EXPIRED_TOKEN"
    }

    // Consume immediately so a single-use token cannot be replayed concurrently.
    await this.cacheService.invalidate(cacheKey)

    const user: User | null = await this.userRepository.one({
      userId: cachedPayload.userId,
    })
    if (
      !user ||
      !user.isActive ||
      user.getChurchId() !== cachedPayload.churchId
    ) {
      this.logger.info(
        "Telegram link token references inactive or mismatched user",
        {
          userId: cachedPayload.userId,
          churchId: cachedPayload.churchId,
        }
      )
      return "INVALID_OR_EXPIRED_TOKEN"
    }

    if (user.hasTelegramBotConnected()) {
      this.logger.info(
        "Rejected Telegram link because user is already connected",
        {
          userId: cachedPayload.userId,
        }
      )
      return "USER_ALREADY_CONNECTED"
    }

    const persistenceResult = await this.userRepository.linkTelegramAccount({
      userId: cachedPayload.userId,
      churchId: cachedPayload.churchId,
      telegramId,
      telegramChatId,
    })

    if (persistenceResult === "TELEGRAM_ALREADY_LINKED") {
      this.logger.info(
        "Rejected Telegram link because Telegram user is already bound",
        {
          userId: cachedPayload.userId,
          telegramId,
        }
      )
      return "TELEGRAM_ALREADY_LINKED"
    }

    if (persistenceResult === "USER_NOT_FOUND_OR_ALREADY_CONNECTED") {
      this.logger.info(
        "Rejected Telegram link due to concurrent or existing connection",
        {
          userId: cachedPayload.userId,
        }
      )
      return "USER_ALREADY_CONNECTED"
    }

    this.logger.info("Telegram user linked to Gloria Finance user", {
      userId: cachedPayload.userId,
      churchId: cachedPayload.churchId,
      telegramId,
      telegramChatId,
    })

    return "LINKED"
  }
}
