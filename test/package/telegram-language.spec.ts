import { describe, expect, it } from "bun:test"
import type { Church } from "@/Church/domain"
import type { IChurchRepository } from "@/Church/domain"
import { TelegramLanguageService } from "@/package/telegram/services/TelegramLanguage.service"

const churches = (church: Church | undefined): IChurchRepository =>
  ({
    findById: async () => church,
  }) as unknown as IChurchRepository

describe("TelegramLanguageService", () => {
  it("returns the language configured for the church", async () => {
    const service = new TelegramLanguageService(
      churches({ getLang: () => "pt-BR" } as unknown as Church)
    )

    await expect(service.forChurch("church-1")).resolves.toBe("pt-BR")
  })

  it("returns undefined when the church cannot be resolved", async () => {
    const service = new TelegramLanguageService(churches(undefined))

    await expect(service.forChurch("church-1")).resolves.toBeUndefined()
  })
})
