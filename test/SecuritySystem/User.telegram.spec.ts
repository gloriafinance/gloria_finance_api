import { User } from "@/SecuritySystem/domain"
import { UserMongoRepository } from "@/SecuritySystem/infrastructure/persistence/UserMongoRepository"

describe("User Telegram bot fields", () => {
  it("defaults isTelegramBotConnected to false on User.create and User.fromPrimitives", () => {
    const created = User.create(
      "Pedro",
      "pedro@church.org",
      "hashed",
      "church-1",
      false
    )
    expect(created.hasTelegramBotConnected()).toBe(false)
    expect(created.toPrimitives().isTelegramBotConnected).toBe(false)

    const hydrated = User.fromPrimitives({
      id: "db-1",
      userId: "user-1",
      churchId: "church-1",
      email: "pedro@church.org",
      name: "Pedro",
      password: "hashed",
      isActive: true,
      createdAt: new Date(),
    })

    expect(hydrated.getUserId()).toBe("user-1")
    expect(hydrated.hasTelegramBotConnected()).toBe(false)
    expect(hydrated.toPrimitives().isTelegramBotConnected).toBe(false)
  })

  it("preserves telegramId, telegramChatId and isTelegramBotConnected when linked", () => {
    const linked = User.fromPrimitives({
      id: "db-2",
      userId: "user-2",
      churchId: "church-1",
      email: "juan@church.org",
      name: "Juan",
      password: "hashed",
      isActive: true,
      createdAt: new Date(),
      telegramId: "987654322",
      telegramChatId: "987654322",
      isTelegramBotConnected: true,
    })

    expect(linked.hasTelegramBotConnected()).toBe(true)
    expect(linked.getTelegramId()).toBe("987654322")
    expect(linked.getTelegramChatId()).toBe("987654322")
    expect(linked.toPrimitives()).toMatchObject({
      telegramId: "987654322",
      telegramChatId: "987654322",
      isTelegramBotConnected: true,
    })
  })

  it("keeps Telegram fields out of unrelated upserts from a stale user snapshot", async () => {
    const staleUser = User.fromPrimitives({
      id: "507f1f77bcf86cd799439011",
      userId: "user-3",
      churchId: "church-1",
      email: "stale@church.org",
      name: "Stale",
      password: "hashed",
      isActive: true,
      createdAt: new Date(),
      telegramId: undefined,
      telegramChatId: undefined,
      isTelegramBotConnected: false,
    })
    const repository = new UserMongoRepository()
    const updateOneSpy = jest
      .spyOn(repository as any, "updateOne")
      .mockResolvedValue(undefined)

    await repository.upsert(staleUser)

    const update = updateOneSpy.mock.calls[0][1] as {
      $set: Record<string, unknown>
    }
    expect(update.$set).not.toHaveProperty("telegramId")
    expect(update.$set).not.toHaveProperty("telegramChatId")
    expect(update.$set).not.toHaveProperty("isTelegramBotConnected")
  })
})
