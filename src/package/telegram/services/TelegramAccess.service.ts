import type { IUserRepository } from "@/SecuritySystem/domain"
import type { AuthorizationService } from "@/SecuritySystem/applications/rbac/AuthorizationService"
import {
  TELEGRAM_PERMISSIONS,
  type TelegramAction,
  type TelegramActor,
} from "../types/TelegramFlow.type"

export interface TelegramAccess {
  resolve(
    chatId: string,
    telegramUserId: string
  ): Promise<TelegramActor | undefined>
  can(actor: TelegramActor, action: TelegramAction): Promise<boolean>
}

export class TelegramAccessService implements TelegramAccess {
  constructor(
    private readonly users: IUserRepository,
    private readonly authorization: Pick<
      AuthorizationService,
      "resolveAuthorization"
    >
  ) {}

  async resolve(
    chatId: string,
    telegramUserId: string
  ): Promise<TelegramActor | undefined> {
    const user = await this.users.one({
      telegramId: telegramUserId,
      telegramChatId: chatId,
      isTelegramBotConnected: true,
      isActive: true,
    })
    if (!user || !user.isActive || !user.hasTelegramBotConnected())
      return undefined
    return {
      chatId,
      telegramUserId,
      churchId: user.getChurchId(),
      userId: user.getUserId(),
    }
  }

  async can(actor: TelegramActor, action: TelegramAction): Promise<boolean> {
    const user = await this.users.findByUserId(actor.userId)
    if (
      !user ||
      !user.isActive ||
      !user.hasTelegramBotConnected() ||
      user.getChurchId() !== actor.churchId ||
      user.getTelegramId() !== actor.telegramUserId ||
      user.getTelegramChatId() !== actor.chatId
    )
      return false
    if (user.isSuperUser) return true
    const { permissions } = await this.authorization.resolveAuthorization(
      actor.churchId,
      actor.userId
    )
    return TELEGRAM_PERMISSIONS[action].some((permission) =>
      permissions.includes(permission)
    )
  }
}
