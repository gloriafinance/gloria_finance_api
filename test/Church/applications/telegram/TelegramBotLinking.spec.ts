import {
  GenerateTelegramConnectToken,
  LinkTelegramAccount,
} from "@/package/chatbot"
import { buildTelegramLinkCacheKey } from "@/package/chatbot/TelegramLinkCache.ts"
import { TelegramAlreadyConnected } from "@/Church/domain"
import {
  type IUserRepository,
  type LinkTelegramAccountInput,
  type LinkTelegramAccountPersistenceResult,
  User,
  UserDisabled,
  UserNotFound,
} from "@/SecuritySystem/domain"
import type { ICacheService } from "@/Shared/domain"
import { Criteria, Paginate } from "@abejarano/ts-mongodb-criteria"

class InMemoryCache implements ICacheService {
  readonly store = new Map<string, { value: unknown; ttlSeconds: number }>()
  failWrites = false

  async set(key: string, value: any, ttlSeconds: number): Promise<boolean> {
    if (this.failWrites) return false

    this.store.set(key, { value, ttlSeconds })
    return true
  }

  async get<T>(key: string): Promise<T | null> {
    const entry = this.store.get(key)
    return entry ? (entry.value as T) : null
  }

  async invalidate(key: string): Promise<void> {
    this.store.delete(key)
  }

  invalidateByPrefix(prefix: string): void {
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key)
      }
    }
  }
}

class InMemoryTelegramUserRepository implements IUserRepository {
  private users = new Map<string, User>()

  seed(user: User) {
    this.users.set(user.getUserId(), user)
  }

  async findByEmail(email: string): Promise<User | undefined> {
    for (const user of this.users.values()) {
      if (user.getEmail() === email) return user
    }
    return undefined
  }

  async findByUserId(userId: string): Promise<User | undefined> {
    return this.users.get(userId)
  }

  async findByMemberIdAndChurchId(): Promise<User | undefined> {
    return undefined
  }

  async findMemberIdsByUserIds(): Promise<string[]> {
    return []
  }

  async deleteByUserId(): Promise<void> {}

  async updatePassword(): Promise<void> {}

  async upsert(user: User): Promise<void> {
    this.users.set(user.getUserId(), user)
  }

  async list<D>(_payload: Criteria): Promise<Paginate<D>> {
    return { count: 0, nextPag: null, results: [] }
  }

  async one(filter: object): Promise<User | null> {
    if (!("userId" in filter) || typeof filter.userId !== "string") {
      return null
    }

    return this.users.get(filter.userId) ?? null
  }

  async many(): Promise<User[]> {
    return []
  }

  async delete(): Promise<void> {}

  async recordSuccessfulPasswordLogin(): Promise<User | null> {
    return null
  }

  async recordSuccessfulSocialLogin(): Promise<User | null> {
    return null
  }

  async linkTelegramAccount(
    input: LinkTelegramAccountInput
  ): Promise<LinkTelegramAccountPersistenceResult> {
    for (const existing of this.users.values()) {
      if (
        existing.getUserId() !== input.userId &&
        (existing.getTelegramId() === input.telegramId ||
          existing.getTelegramChatId() === input.telegramChatId)
      ) {
        return "TELEGRAM_ALREADY_LINKED"
      }
    }

    const user = this.users.get(input.userId)
    if (
      !user ||
      !user.isActive ||
      user.getChurchId() !== input.churchId ||
      user.hasTelegramBotConnected()
    ) {
      return "USER_NOT_FOUND_OR_ALREADY_CONNECTED"
    }

    const updated = User.fromPrimitives({
      ...user.toPrimitives(),
      id: user.getId(),
      telegramId: input.telegramId,
      telegramChatId: input.telegramChatId,
      isTelegramBotConnected: true,
    })
    this.users.set(updated.getUserId(), updated)

    return "LINKED"
  }
}

const buildUser = (overrides: Record<string, unknown> = {}) =>
  User.fromPrimitives({
    id: "db-1",
    userId: "user-1",
    churchId: "church-1",
    email: "treasurer@church.org",
    name: "Pedro",
    password: "hash",
    isActive: true,
    createdAt: new Date(),
    isSuperUser: false,
    isTelegramBotConnected: false,
    ...overrides,
  })

describe("Telegram bot linking flow", () => {
  it("generates a 5-minute token bound to userId and churchId", async () => {
    const repo = new InMemoryTelegramUserRepository()
    const cache = new InMemoryCache()
    repo.seed(buildUser())

    const useCase = new GenerateTelegramConnectToken(repo, cache)
    const result = await useCase.execute({
      userId: "user-1",
      churchId: "church-1",
      lang: "pt-BR",
    })

    expect(result.token).toBeTruthy()
    const cached = cache.store.get(buildTelegramLinkCacheKey(result.token))
    expect(cached?.ttlSeconds).toBe(300)
    expect(cached?.value).toEqual({
      token: result.token,
      churchId: "church-1",
      userId: "user-1",
      lang: "pt-BR",
    })
  })

  it("prevents generating a token if the user is already connected", async () => {
    const repo = new InMemoryTelegramUserRepository()
    const cache = new InMemoryCache()
    repo.seed(
      buildUser({
        isTelegramBotConnected: true,
        telegramId: "987654321",
        telegramChatId: "987654321",
      })
    )

    const useCase = new GenerateTelegramConnectToken(repo, cache)

    await expect(
      useCase.execute({
        userId: "user-1",
        churchId: "church-1",
        lang: "pt-BR",
      })
    ).rejects.toBeInstanceOf(TelegramAlreadyConnected)
    expect(cache.store.size).toBe(0)
  })

  it("does not return a token when cache storage fails", async () => {
    const repo = new InMemoryTelegramUserRepository()
    const cache = new InMemoryCache()
    repo.seed(buildUser())
    cache.failWrites = true

    const useCase = new GenerateTelegramConnectToken(repo, cache)

    await expect(
      useCase.execute({
        userId: "user-1",
        churchId: "church-1",
        lang: "pt-BR",
      })
    ).rejects.toThrow("Failed to store Telegram link token.")
    expect(cache.store.size).toBe(0)
  })

  it("rejects unknown or inactive users when generating a token", async () => {
    const repo = new InMemoryTelegramUserRepository()
    const cache = new InMemoryCache()
    const useCase = new GenerateTelegramConnectToken(repo, cache)

    await expect(
      useCase.execute({
        userId: "missing",
        churchId: "church-1",
        lang: "pt-BR",
      })
    ).rejects.toBeInstanceOf(UserNotFound)

    repo.seed(buildUser({ userId: "inactive-user", isActive: false }))
    await expect(
      useCase.execute({
        userId: "inactive-user",
        churchId: "church-1",
        lang: "pt-BR",
      })
    ).rejects.toBeInstanceOf(UserDisabled)
  })

  it("links user 1:1 on valid token and invalidates the token for single use", async () => {
    const repo = new InMemoryTelegramUserRepository()
    const cache = new InMemoryCache()
    repo.seed(buildUser())

    const { token } = await new GenerateTelegramConnectToken(
      repo,
      cache
    ).execute({
      userId: "user-1",
      churchId: "church-1",
      lang: "pt-BR",
    })

    const linker = new LinkTelegramAccount(repo, cache)
    const firstResult = await linker.execute({
      token,
      telegramId: "987654321",
      telegramChatId: "987654321",
    })

    expect(firstResult).toEqual({ status: "LINKED", lang: "pt-BR" })
    expect(cache.store.size).toBe(0)

    const updated = await repo.findByUserId("user-1")
    expect(updated?.hasTelegramBotConnected()).toBe(true)
    expect(updated?.getTelegramId()).toBe("987654321")
    expect(updated?.getTelegramChatId()).toBe("987654321")

    const replayResult = await linker.execute({
      token,
      telegramId: "987654321",
      telegramChatId: "987654321",
    })
    expect(replayResult.status).toBe("INVALID_OR_EXPIRED_TOKEN")
  })

  it("keeps the language stored in the token so the webhook can reply in it", async () => {
    const repo = new InMemoryTelegramUserRepository()
    const cache = new InMemoryCache()
    repo.seed(buildUser())

    const { token } = await new GenerateTelegramConnectToken(
      repo,
      cache
    ).execute({
      userId: "user-1",
      churchId: "church-1",
      lang: "es",
    })

    const result = await new LinkTelegramAccount(repo, cache).execute({
      token,
      telegramId: "987654321",
      telegramChatId: "987654321",
    })

    expect(result).toEqual({ status: "LINKED", lang: "es" })
  })

  it("enforces 1 ERP user === 1 Telegram user when Telegram account is already linked", async () => {
    const repo = new InMemoryTelegramUserRepository()
    const cache = new InMemoryCache()
    repo.seed(
      buildUser({
        userId: "user-1",
        isTelegramBotConnected: true,
        telegramId: "987654321",
        telegramChatId: "987654321",
      })
    )
    repo.seed(
      buildUser({
        userId: "user-2",
        email: "second@church.org",
        isTelegramBotConnected: false,
      })
    )

    const { token } = await new GenerateTelegramConnectToken(
      repo,
      cache
    ).execute({
      userId: "user-2",
      churchId: "church-1",
      lang: "pt-BR",
    })

    const result = await new LinkTelegramAccount(repo, cache).execute({
      token,
      telegramId: "987654321",
      telegramChatId: "987654321",
    })

    expect(result.status).toBe("TELEGRAM_ALREADY_LINKED")
    const secondUser = await repo.findByUserId("user-2")
    expect(secondUser?.hasTelegramBotConnected()).toBe(false)
  })
})
