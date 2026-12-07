import { randomUUID } from "node:crypto"
import { Logger } from "@/Shared/adapter"
import { GenericException, type ICacheService } from "@/Shared/domain"
import {
  type IUserRepository,
  UserDisabled,
  UserNotFound,
} from "@/SecuritySystem/domain"
import { TelegramAlreadyConnected } from "@/Church/domain"
import {
  buildTelegramLinkCacheKey,
  TELEGRAM_LINK_TOKEN_TTL_SECONDS,
  type TelegramLinkTokenPayload,
} from "./TelegramLinkCache.ts"

export type GenerateTelegramConnectTokenInput = {
  userId: string
  churchId: string
  lang: string
}

export type GenerateTelegramConnectTokenOutput = {
  token: string
}

export class GenerateTelegramConnectToken {
  private readonly logger = Logger(GenerateTelegramConnectToken.name)

  constructor(
    private readonly userRepository: IUserRepository,
    private readonly cacheService: ICacheService
  ) {}

  async execute(
    input: GenerateTelegramConnectTokenInput
  ): Promise<GenerateTelegramConnectTokenOutput> {
    const userId = typeof input.userId === "string" ? input.userId.trim() : ""
    const churchId =
      typeof input.churchId === "string" ? input.churchId.trim() : ""
    const lang = input.lang

    if (!userId || !churchId) {
      throw new GenericException(
        "Authenticated userId and churchId are required."
      )
    }

    const user = await this.userRepository.one({ userId, churchId })
    if (!user) {
      this.logger.info("Telegram token requested for unknown user", {
        userId,
        churchId,
      })
      throw new UserNotFound(userId)
    }

    if (!user.isActive) {
      throw new UserDisabled(user.getEmail())
    }

    if (user.hasTelegramBotConnected()) {
      throw new TelegramAlreadyConnected()
    }

    const token = randomUUID()
    const payload: TelegramLinkTokenPayload = {
      token,
      churchId,
      userId,
      lang,
    }

    const tokenStored = await this.cacheService.set(
      buildTelegramLinkCacheKey(token),
      payload,
      TELEGRAM_LINK_TOKEN_TTL_SECONDS
    )
    if (!tokenStored) {
      throw new Error("Failed to store Telegram link token.")
    }

    this.logger.info("Generated temporary Telegram link token", {
      userId,
      churchId,
      ttlSeconds: TELEGRAM_LINK_TOKEN_TTL_SECONDS,
    })

    return { token }
  }
}
