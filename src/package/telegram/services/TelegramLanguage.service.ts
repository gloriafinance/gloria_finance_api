import type { IChurchRepository, IMemberRepository } from "@/Church/domain"

export type TelegramLanguageSubject = {
  churchId: string
  memberId?: string
}

export interface TelegramLanguage {
  /**
   * Same resolution the app uses for the authenticated user: member settings
   * first, then the church configuration. Never the Telegram profile language.
   */
  resolve(subject: TelegramLanguageSubject): Promise<string | undefined>
}

export class TelegramLanguageService implements TelegramLanguage {
  constructor(
    private readonly members: IMemberRepository,
    private readonly churches: IChurchRepository
  ) {}

  async resolve(subject: TelegramLanguageSubject): Promise<string | undefined> {
    if (subject.memberId) {
      const member = await this.members.one({
        memberId: subject.memberId,
        "church.churchId": subject.churchId,
      })
      const lang = member?.getSettings()?.lang
      if (lang) return lang
    }

    const church = await this.churches.findById(subject.churchId)
    return church?.getLang()
  }
}
