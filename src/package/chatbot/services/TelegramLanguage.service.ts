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
  resolve(
    subject: TelegramLanguageSubject
  ): Promise<{ lang: string; country: string } | undefined>
}

export class TelegramLanguageService implements TelegramLanguage {
  constructor(
    private readonly members: IMemberRepository,
    private readonly churches: IChurchRepository
  ) {}

  async resolve(
    subject: TelegramLanguageSubject
  ): Promise<{ lang: string; country: string } | undefined> {
    const church = await this.churches.one({ churchId: subject.churchId })
    if (!church) return undefined

    const { country, lang: churchLang } = church.toPrimitives()

    if (subject.memberId) {
      const member = await this.members.one({
        memberId: subject.memberId,
        "church.churchId": subject.churchId,
      })
      const lang = member?.getSettings()?.lang
      if (lang)
        return {
          lang,
          country,
        }
    }

    if (churchLang) return { lang: churchLang, country }

    return undefined
  }
}
