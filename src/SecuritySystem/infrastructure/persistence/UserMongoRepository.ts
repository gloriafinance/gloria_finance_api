import {
  type IUserRepository,
  type LinkTelegramAccountInput,
  type LinkTelegramAccountPersistenceResult,
  User,
} from "../../domain"
import { Collection, MongoServerError, ObjectId } from "mongodb"
import { MongoRepository } from "@abejarano/ts-mongodb-criteria"
import type {
  IRepository,
  MongoTransaction,
} from "@abejarano/ts-mongodb-criteria"

interface Repository extends IUserRepository, IRepository<User> {}

export class UserMongoRepository
  extends MongoRepository<User>
  implements Repository
{
  private static instance: UserMongoRepository

  constructor() {
    super(User)
  }

  static getInstance(): UserMongoRepository {
    if (!UserMongoRepository.instance) {
      UserMongoRepository.instance = new UserMongoRepository()
    }
    return UserMongoRepository.instance
  }

  override async upsert(
    user: User,
    transaction?: MongoTransaction
  ): Promise<void> {
    const primitives: Record<string, unknown> = { ...user.toPrimitives() }
    delete primitives.telegramId
    delete primitives.telegramChatId
    delete primitives.isTelegramBotConnected

    const currentId = user.getId()
    const mongoId =
      currentId === undefined ? new ObjectId() : new ObjectId(currentId)
    if (currentId === undefined) {
      user.assignId(mongoId.toString())
    }

    await this.updateOne({ _id: mongoId }, { $set: primitives }, transaction)
  }

  async findByEmail(email: string): Promise<User | undefined> {
    const collection = await this.collection()
    const result = await collection.findOne({ email })
    if (!result) return undefined

    return User.fromPrimitives({ ...result, id: result._id.toString() })
  }

  async findByUserId(userId: string): Promise<User | undefined> {
    const collection = await this.collection()
    const result = await collection.findOne({ userId })
    if (!result) return undefined

    return User.fromPrimitives({ ...result, id: result._id.toString() })
  }

  async findByMemberIdAndChurchId(
    memberId: string,
    churchId: string
  ): Promise<User | undefined> {
    const collection = await this.collection()
    const result = await collection.findOne({ memberId, churchId })
    if (!result) return undefined

    return User.fromPrimitives({ ...result, id: result._id.toString() })
  }

  async findMemberIdsByUserIds(
    churchId: string,
    userIds: string[]
  ): Promise<string[]> {
    if (userIds.length === 0) return []
    const collection = await this.collection()
    const users = await collection
      .find(
        { churchId, userId: { $in: userIds }, memberId: { $type: "string" } },
        { projection: { memberId: 1 } }
      )
      .toArray()
    return users.flatMap((user) =>
      typeof user.memberId === "string" ? [user.memberId] : []
    )
  }

  async deleteByUserId(userId: string): Promise<void> {
    const collection = await this.collection()
    await collection.deleteOne({ userId })
  }

  async updatePassword(user: User): Promise<void> {
    const collection = await this.collection()

    await collection.updateOne(
      { _id: new ObjectId(user.getId()) },
      {
        $set: {
          password: user.getPassword(),
        },
      }
    )
  }

  async linkTelegramAccount(
    input: LinkTelegramAccountInput
  ): Promise<LinkTelegramAccountPersistenceResult> {
    const collection = await this.collection()

    try {
      const result = await collection.updateOne(
        {
          userId: input.userId,
          churchId: input.churchId,
          isActive: true,
          isTelegramBotConnected: { $ne: true },
        },
        {
          $set: {
            telegramId: input.telegramId,
            telegramChatId: input.telegramChatId,
            isTelegramBotConnected: true,
          },
        }
      )

      if (result.matchedCount === 0) {
        return "USER_NOT_FOUND_OR_ALREADY_CONNECTED"
      }

      return "LINKED"
    } catch (error: unknown) {
      if (this.isDuplicateKeyError(error)) {
        return "TELEGRAM_ALREADY_LINKED"
      }
      throw error
    }
  }

  private isDuplicateKeyError(error: unknown): boolean {
    if (error instanceof MongoServerError) {
      return error.code === 11000
    }
    return (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: unknown }).code === 11000
    )
  }

  protected async ensureIndexes(collection: Collection): Promise<void> {
    await collection.createIndex(
      { telegramId: 1 },
      {
        unique: true,
        name: "idx_bk_users_telegram_id_unique",
        partialFilterExpression: {
          telegramId: { $type: "string" },
        },
      }
    )

    await collection.createIndex(
      { telegramChatId: 1 },
      {
        unique: true,
        name: "idx_bk_users_telegram_chat_id_unique",
        partialFilterExpression: {
          telegramChatId: { $type: "string" },
        },
      }
    )
  }
}
