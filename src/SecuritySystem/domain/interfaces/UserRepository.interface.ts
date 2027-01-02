import { User } from "../User"
import { type IRepository } from "@abejarano/ts-mongodb-criteria"

export type LinkTelegramAccountInput = {
  userId: string
  churchId: string
  telegramId: string
  telegramChatId: string
}

export type LinkTelegramAccountPersistenceResult =
  "LINKED" | "USER_NOT_FOUND_OR_ALREADY_CONNECTED" | "TELEGRAM_ALREADY_LINKED"

export type RecordSuccessfulSocialLoginInput = {
  recordId: string
  userId: string
  email: string
  lastLogin: Date
}

export type RecordSuccessfulPasswordLoginInput = {
  recordId: string
  userId: string
  email: string
  passwordHash: string
  lastLogin: Date
}

export interface IUserRepository extends IRepository<User> {
  findByEmail(email: string): Promise<User | undefined>

  findByUserId(userId: string): Promise<User | undefined>

  findByMemberIdAndChurchId(
    memberId: string,
    churchId: string
  ): Promise<User | undefined>

  findMemberIdsByUserIds(churchId: string, userIds: string[]): Promise<string[]>

  deleteByUserId(userId: string): Promise<void>

  updatePassword(user: User): Promise<void>

  recordSuccessfulPasswordLogin(
    input: RecordSuccessfulPasswordLoginInput
  ): Promise<User | null>

  recordSuccessfulSocialLogin(
    input: RecordSuccessfulSocialLoginInput
  ): Promise<User | null>

  linkTelegramAccount(
    input: LinkTelegramAccountInput
  ): Promise<LinkTelegramAccountPersistenceResult>
}
