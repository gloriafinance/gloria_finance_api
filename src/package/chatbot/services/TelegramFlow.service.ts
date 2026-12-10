import { randomUUID } from "node:crypto"
import {
  resolveTelegramMenuAction,
  getTelegramReplyCatalog,
} from "../localization/TelegramLinkReply.localization"
import {
  stepPrompt,
  telegramFlowText,
} from "../localization/TelegramFlow.localization"
import {
  appendAttachment,
  callbackData,
  currentStep,
  isComplete,
  PAGE_SIZE,
  parseCallback,
  setSelection,
  type TelegramEvent,
  type TelegramSession,
} from "../types/TelegramFlow.type"
import type {
  TelegramSessionStore,
  TelegramSessionTransaction,
} from "./TelegramSession.service"
import type { TelegramAccess } from "./TelegramAccess.service"
import type { TelegramLanguage } from "./TelegramLanguage.service"
import type { TelegramFinancialCatalogs } from "./chatbot/FinancialTools"
import type { TelegramChatBotService, InlineKeyboard } from "./ChatBot.service"

export type TelegramFlowBot = Pick<
  TelegramChatBotService,
  "sendMainMenu" | "sendTelegramMessage" | "sendOptions" | "answerCallbackQuery"
>

export class TelegramFlowService {
  constructor(
    private readonly sessions: TelegramSessionStore,
    private readonly access: TelegramAccess,
    private readonly language: TelegramLanguage,
    private readonly catalogs: TelegramFinancialCatalogs,
    private readonly bot: TelegramFlowBot,
    private readonly dispatch: (session: TelegramSession) => Promise<void>
  ) {}

  async execute(event: TelegramEvent): Promise<void> {
    const actor = await this.access.resolve(event.chatId, event.telegramUserId)
    if (event.callback) {
      // A stale callback acknowledgement must not prevent processing an update.
      await this.bot
        .answerCallbackQuery(event.callback.id)
        .catch(() => undefined)
    }
    if (!actor) {
      await this.bot.sendTelegramMessage(
        event.chatId,
        getTelegramReplyCatalog(event.lang).missingToken
      )
      return
    }

    await this.sessions.run(actor, event.updateId, async (transaction) => {
      let session = await transaction.read()
      // The linked user language (member settings, then church) is the source of
      // truth. It is resolved on every update so a language change or a stale
      // session never keeps the conversation in the wrong language.
      const { lang, country } = (await this.language.resolve({
        churchId: actor.churchId,
        memberId: actor.memberId,
      })) ?? { lang: event.lang, country: "pt-BR" }

      if (session && session.lang !== lang) session.lang = lang
      if (session && session.country !== country) session.country = country

      const text = telegramFlowText(lang)
      const menu = (message: string) =>
        this.bot.sendMainMenu({ chatId: actor.chatId, lang, message })
      const command = /^\/(start|cancel)(?:@[a-z0-9_]+)?$/.exec(
        event.text?.trim().toLowerCase() ?? ""
      )?.[1]

      if (command === "start") {
        await transaction.clear()
        await menu(text.welcome)
        return
      }
      if (session && !(await this.access.can(actor, session.action))) {
        await transaction.clear()
        await menu(text.forbidden)
        return
      }
      if (session?.ready) {
        await this.finalize(session, transaction)
        return
      }
      if (command === "cancel") {
        await transaction.clear()
        await menu(text.cancelled)
        return
      }
      if (!session) {
        if (event.callback) {
          await menu(text.expired)
          return
        }
        const action = resolveTelegramMenuAction(event.text ?? "", lang)
        if (!action || action === "HELP") {
          await menu(action === "HELP" ? text.help : text.welcome)
          return
        }
        if (!(await this.access.can(actor, action))) {
          await menu(text.forbidden)
          return
        }
        session = {
          ...actor,
          sessionId: randomUUID(),
          action,
          lang,
          country,
          revision: 0,
          stepIndex: 0,
          page: 0,
          options: [],
          data: { attachments: [] },
          ready: false,
        }
        await this.loadOptions(session)
        await transaction.save(session)
        await this.render(session)
        return
      }

      const step = currentStep(session)
      if (event.callback) {
        const value = parseCallback(session, event.callback.data)
        if (!value) {
          await this.render(session)
          return
        }
        if (value === "cancel") {
          await transaction.clear()
          await menu(text.cancelled)
          return
        }
        if (step === "ATTACHMENTS") {
          if (value === "finish" && isComplete(session)) {
            // A durable job is accepted before the draft is removed.
            session.ready = true
            await transaction.save(session)
            await this.finalize(session, transaction)
            return
          }
        } else if (value === "next" || value === "previous") {
          const page = session.page + (value === "next" ? 1 : -1)
          if (page >= 0 && page * PAGE_SIZE < session.options.length) {
            session.page = page
            session.revision++
            await transaction.save(session)
          }
        } else if (/^\d+$/.test(value)) {
          const index = Number(value)
          const option = session.options[index]
          const onPage =
            index >= session.page * PAGE_SIZE &&
            index < (session.page + 1) * PAGE_SIZE
          if (option && onPage) {
            const active = await this.catalogs.list(
              actor.churchId,
              session.action,
              step
            )
            if (!active.some((item) => item.id === option.id)) {
              session.options = active
              session.page = 0
              session.revision++
            } else {
              setSelection(session, step, option.id)
              session.stepIndex++
              session.revision++
              session.page = 0
              if (currentStep(session) === "ATTACHMENTS") {
                session.attachmentAfterMessageId = event.messageId
              }
              await this.loadOptions(session)
            }
            await transaction.save(session)
          }
        }
      } else if (step === "ATTACHMENTS" && event.attachment) {
        const duplicate = session.data.attachments.some(
          (file) => file.messageId === event.messageId
        )
        if (appendAttachment(session, event.attachment))
          await transaction.save(session)
        else if (!duplicate)
          await this.bot.sendTelegramMessage(actor.chatId, text.invalid)
      }

      await this.render(session)
    })
  }

  private async loadOptions(session: TelegramSession): Promise<void> {
    const step = currentStep(session)
    session.options =
      step === "ATTACHMENTS"
        ? []
        : await this.catalogs.list(session.churchId, session.action, step)
  }

  private async render(session: TelegramSession): Promise<void> {
    const step = currentStep(session)
    const text = telegramFlowText(session.lang)
    const button = (label: string, value: string) => ({
      text: label,
      callback_data: callbackData(session, value),
    })
    let message = stepPrompt(step, session.lang)
    const keyboard: InlineKeyboard = []

    if (step === "ATTACHMENTS") {
      message += "\n" + text.count + " " + session.data.attachments.length
      if (isComplete(session)) keyboard.push([button(text.finish, "finish")])
    } else {
      const start = session.page * PAGE_SIZE
      session.options.slice(start, start + PAGE_SIZE).forEach((item, index) => {
        keyboard.push([button(item.label, String(start + index))])
      })
      const navigation = []
      if (session.page > 0) navigation.push(button(text.previous, "previous"))
      if (start + PAGE_SIZE < session.options.length)
        navigation.push(button(text.next, "next"))
      if (navigation.length) keyboard.push(navigation)
      if (!session.options.length) message += "\n" + text.empty
    }
    keyboard.push([button(text.cancel, "cancel")])
    await this.bot.sendOptions(session.chatId, message, keyboard)
  }

  private async finalize(
    session: TelegramSession,
    transaction: TelegramSessionTransaction
  ): Promise<void> {
    if (!isComplete(session)) throw new Error("Telegram session is incomplete")
    await this.dispatch(session)
    await transaction.clear()
    await this.bot.sendMainMenu({
      chatId: session.chatId,
      lang: session.lang,
      message: telegramFlowText(session.lang).queued,
    })
  }
}
