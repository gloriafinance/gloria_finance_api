import type { IChurchRepository } from "@/Church/domain"

export interface TelegramLanguage {
  /** Language configured for the church, never guessed from the Telegram profile. */
  forChurch(churchId: string): Promise<string | undefined>
}

export class TelegramLanguageService implements TelegramLanguage {
  constructor(private readonly churches: IChurchRepository) {}

  async forChurch(churchId: string): Promise<string | undefined> {
    const church = await this.churches.findById(churchId)
    return church?.getLang()
  }
}
