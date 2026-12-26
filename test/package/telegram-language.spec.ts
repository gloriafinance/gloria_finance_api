import { describe, expect, it } from "bun:test"
import type {
  Church,
  IChurchRepository,
  IMemberRepository,
  Member,
} from "@/Church/domain"
import { TelegramLanguageService } from "@/package/chatbot/services/TelegramLanguage.service"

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

const churches = (
  church: Church | undefined,
  filters: object[] = []
): IChurchRepository =>
  ({
    one: async (filter: object) => {
      filters.push(filter)
      return church
    },
  }) as unknown as IChurchRepository

const buildMember = (lang?: string) =>
  ({
    getSettings: () => ({ lang }),
  }) as unknown as Member

const buildChurch = (lang: string, country = "BR") =>
  ({
    getLang: () => lang,
    getCountry: () => country,
    getTimezone: () => "America/Manaus",
  }) as unknown as Church

describe("TelegramLanguageService", () => {
  it("prefers the member language over the church language", async () => {
    const service = new TelegramLanguageService(
      members(buildMember("pt-BR")),
      churches(buildChurch("es", "AR"))
    )

    await expect(
      service.resolve({ churchId: "church-1", memberId: "member-1" })
    ).resolves.toEqual({
      lang: "pt-BR",
      country: "AR",
      timezone: "America/Manaus",
    })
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

  it("looks up the actor church", async () => {
    const filters: object[] = []
    const service = new TelegramLanguageService(
      members(null),
      churches(buildChurch("pt-BR"), filters)
    )

    await service.resolve({ churchId: "church-1" })

    expect(filters).toEqual([{ churchId: "church-1" }])
  })

  it("falls back to the church when the member has no language", async () => {
    const service = new TelegramLanguageService(
      members(buildMember(undefined)),
      churches(buildChurch("es", "AR"))
    )

    await expect(
      service.resolve({ churchId: "church-1", memberId: "member-1" })
    ).resolves.toEqual({
      lang: "es",
      country: "AR",
      timezone: "America/Manaus",
    })
  })

  it("uses the church language when the actor has no member", async () => {
    const service = new TelegramLanguageService(
      members(null),
      churches(buildChurch("pt-BR"))
    )

    await expect(service.resolve({ churchId: "church-1" })).resolves.toEqual({
      lang: "pt-BR",
      country: "BR",
      timezone: "America/Manaus",
    })
  })

  it("returns undefined when the church does not resolve", async () => {
    const memberFilters: object[] = []
    const service = new TelegramLanguageService(
      members(buildMember("pt-BR"), memberFilters),
      churches(undefined)
    )

    await expect(
      service.resolve({ churchId: "church-1", memberId: "member-1" })
    ).resolves.toBeUndefined()
    expect(memberFilters).toHaveLength(0)
  })
})
