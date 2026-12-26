import { describe, expect, it } from "bun:test"
import { TelegramAccessService } from "@/package/chatbot/services/TelegramAccess.service"
import type { AuthorizationService } from "@/SecuritySystem/applications/rbac/AuthorizationService"
import type { IUserRepository, User } from "@/SecuritySystem/domain"
import type { TelegramActor } from "@/package/chatbot/types/TelegramFlow.type"

const actor: TelegramActor = {
  churchId: "church-1",
  userId: "user-1",
  chatId: "100",
  telegramUserId: "100",
  memberId: "member-1",
}

type UserState = {
  active: boolean
  connected: boolean
  superUser: boolean
  churchId: string
  telegramId: string
  telegramChatId: string
}

const linkedUser = (overrides: Partial<UserState> = {}): User => {
  const state: UserState = {
    active: true,
    connected: true,
    superUser: false,
    churchId: "church-1",
    telegramId: "100",
    telegramChatId: "100",
    ...overrides,
  }
  return {
    isActive: state.active,
    isSuperUser: state.superUser,
    hasTelegramBotConnected: () => state.connected,
    getUserId: () => "user-1",
    getMemberId: () => "member-1",
    getChurchId: () => state.churchId,
    getTelegramId: () => state.telegramId,
    getTelegramChatId: () => state.telegramChatId,
  } as unknown as User
}

const users = (user: User | null): IUserRepository =>
  ({
    one: async () => user,
    findByUserId: async () => user ?? undefined,
  }) as unknown as IUserRepository

const authorization = (
  permissions: string[]
): Pick<AuthorizationService, "resolveAuthorization"> =>
  ({
    resolveAuthorization: async () => ({ roles: [], permissions }),
  }) as unknown as Pick<AuthorizationService, "resolveAuthorization">

describe("TelegramAccessService", () => {
  it("resolves a linked, active user to the current actor", async () => {
    const service = new TelegramAccessService(
      users(linkedUser()),
      authorization([])
    )

    await expect(service.resolve("100", "100")).resolves.toEqual(actor)
  })

  it("does not resolve a Telegram account that is not linked", async () => {
    const service = new TelegramAccessService(users(null), authorization([]))

    await expect(service.resolve("100", "100")).resolves.toBeUndefined()
  })

  it("does not resolve a user without the bot connection flag", async () => {
    const service = new TelegramAccessService(
      users(linkedUser({ connected: false })),
      authorization([])
    )

    await expect(service.resolve("100", "100")).resolves.toBeUndefined()
  })

  it("does not resolve an inactive user", async () => {
    const service = new TelegramAccessService(
      users(linkedUser({ active: false })),
      authorization([])
    )

    await expect(service.resolve("100", "100")).resolves.toBeUndefined()
  })

  it("authorizes a superuser without consulting RBAC", async () => {
    let consulted = false
    const service = new TelegramAccessService(
      users(linkedUser({ superUser: true })),
      {
        resolveAuthorization: async () => {
          consulted = true
          return { roles: [], permissions: [] }
        },
      } as unknown as Pick<AuthorizationService, "resolveAuthorization">
    )

    await expect(service.can(actor, "PURCHASE")).resolves.toBe(true)
    expect(consulted).toBe(false)
  })

  it("authorizes the exact permission required by the action", async () => {
    const service = new TelegramAccessService(
      users(linkedUser()),
      authorization(["purchases:manage"])
    )

    await expect(service.can(actor, "PURCHASE")).resolves.toBe(true)
    await expect(service.can(actor, "INCOME")).resolves.toBe(false)
    await expect(service.can(actor, "EXPENSE")).resolves.toBe(false)

    const financialRecordsService = new TelegramAccessService(
      users(linkedUser()),
      authorization(["financial_records:create"])
    )

    await expect(financialRecordsService.can(actor, "INCOME")).resolves.toBe(
      true
    )
    await expect(financialRecordsService.can(actor, "EXPENSE")).resolves.toBe(
      true
    )
  })

  it("rejects an actor whose chat no longer matches the linked account", async () => {
    const service = new TelegramAccessService(
      users(linkedUser()),
      authorization(["purchases:manage"])
    )

    await expect(
      service.can({ ...actor, chatId: "200" }, "PURCHASE")
    ).resolves.toBe(false)
  })

  it("rejects an actor whose user was unlinked after the session started", async () => {
    const service = new TelegramAccessService(
      users(linkedUser({ connected: false })),
      authorization(["purchases:manage"])
    )

    await expect(service.can(actor, "PURCHASE")).resolves.toBe(false)
  })
})
