import {
  type IUserRepository,
  type LinkTelegramAccountInput,
  type LinkTelegramAccountPersistenceResult,
  type RecordSuccessfulPasswordLoginInput,
  type RecordSuccessfulSocialLoginInput,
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

    await this.updateOne(
      { userId: primitives.userId },
      { $set: primitives },
      transaction
    )
  }

  async findByEmail(email: string): Promise<User | undefined> {
    const result = await this.one({ email })
    if (!result) return undefined

    return User.fromPrimitives({ ...result })
  }

  async findByUserId(userId: string): Promise<User | undefined> {
    const result = await this.one({ userId })
    if (!result) return undefined

    return User.fromPrimitives({ ...result })
  }

  async findByMemberIdAndChurchId(
    memberId: string,
    churchId: string
  ): Promise<User | undefined> {
    const result = await this.one({ memberId, churchId })
    if (!result) return undefined

    return User.fromPrimitives({ ...result })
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

  // Authentication evidence belongs to the exact document/hash that was
  // checked. Do not upsert a stale aggregate after the asynchronous bcrypt.
  async recordSuccessfulPasswordLogin(
    input: RecordSuccessfulPasswordLoginInput
  ): Promise<User | null> {
    if (!ObjectId.isValid(input.recordId)) return null
    const collection = await this.collection()
    const document = await collection.findOneAndUpdate(
      {
        _id: new ObjectId(input.recordId),
        userId: input.userId,
        email: input.email,
        isActive: true,
        password: input.passwordHash,
      },
      { $set: { lastLogin: input.lastLogin } },
      {
        returnDocument: "after",
        upsert: false,
        writeConcern: { w: "majority", journal: true, wtimeoutMS: 5000 },
      }
    )
    if (!document) return null
    const user = User.fromPrimitives(document)
    user.assignId(document._id.toString())
    return user
  }

  // The verified provider proves the email, not the local password.
  async recordSuccessfulSocialLogin(
    input: RecordSuccessfulSocialLoginInput
  ): Promise<User | null> {
    if (!ObjectId.isValid(input.recordId)) return null
    const collection = await this.collection()
    const document = await collection.findOneAndUpdate(
      {
        _id: new ObjectId(input.recordId),
        userId: input.userId,
        email: input.email,
        isActive: true,
      },
      { $set: { lastLogin: input.lastLogin } },
      {
        returnDocument: "after",
        upsert: false,
        writeConcern: { w: "majority", journal: true, wtimeoutMS: 5000 },
      }
    )
    if (!document) return null
    const user = User.fromPrimitives(document)
    user.assignId(document._id.toString())
    return user
  }

  async updatePassword(user: User): Promise<void> {
    const collection = await this.collection()

    await collection.updateOne(
      { userId: user.getUserId() },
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

  /** Provision the existing indexes before accepting MCP interactions. */
  async initializeIndexes(): Promise<void> {
    await this.ensureIndexesOnce()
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
}
