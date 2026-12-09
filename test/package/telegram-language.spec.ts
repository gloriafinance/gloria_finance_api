import { describe, expect, it } from "bun:test"
import type { Church, IChurchRepository, IMemberRepository, Member } from "@/Church/domain"
import { TelegramLanguageService } from "@/package/telegram/services/TelegramLanguage.service"

const members = (
  member: Member | null,
  filters: object[] = []
): IMemberRepository =>
  ({
    one: async (filter: object) => {
      filters.push(filter)
      return member
    },
  }) as unknown as IMemberRepository

const churches = (church: Church | undefined): IChurchRepository =>
  ({
    findById: async () => church,
  }) as unknown as IChurchRepository

const buildMember = (lang?: string) =>
  ({
    getSettings: () => ({ lang }),
  }) as unknown as Member

const buildChurch = (lang: string) =>
  ({
    getLang: () => lang,
  }) as unknown as Church

describe("TelegramLanguageService", () => {
  it("prefers the member language over the church language", async () => {
    const service = new TelegramLanguageService(
      members(buildMember("pt-BR")),
      churches(buildChurch("es"))
    )

    await expect(
      service.resolve({ churchId: "church-1", memberId: "member-1" })
    ).resolves.toBe("pt-BR")
  })

  it("looks up the member inside the actor church", async () => {
    const filters: object[] = []
    const service = new TelegramLanguageService(
      members(buildMember("pt-BR"), filters),
      churches(buildChurch("es"))
    )

    await service.resolve({ churchId: "church-1", memberId: "member-1" })

    expect(filters).toEqual([
      { memberId: "member-1", "church.churchId": "church-1" },
    ])
  })

  it("falls back to the church when the member has no language", async () => {
    const service = new TelegramLanguageService(
      members(buildMember(undefined)),
      churches(buildChurch("es"))
    )

    await expect(
      service.resolve({ churchId: "church-1", memberId: "member-1" })
    ).resolves.toBe("es")
  })

  it("uses the church language when the actor has no member", async () => {
    const service = new TelegramLanguageService(
      members(null),
      churches(buildChurch("pt-BR"))
    )

    await expect(service.resolve({ churchId: "church-1" })).resolves.toBe(
      "pt-BR"
    )
  })

  it("returns undefined when neither the member nor the church resolves", async () => {
    const service = new TelegramLanguageService(
      members(null),
      churches(undefined)
    )

    await expect(
      service.resolve({ churchId: "church-1", memberId: "member-1" })
    ).resolves.toBeUndefined()
  })
})
