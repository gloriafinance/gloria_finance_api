import { randomUUID } from "node:crypto"
import {
  getTelegramReplyCatalog,
  resolveTelegramMenuAction,
} from "../localization/TelegramLinkReply.localization"
import { telegramFlowText } from "../localization/TelegramFlow.localization"
import {
  appendAttachment,
  currentStepDefinition,
  isActionAvailable,
  isComplete,
  parseCallback,
  writeStepValue,
  type CatalogStepDefinition,
  type TextStepDefinition,
} from "../types/TelegramFlow.definition"
import {
  PAGE_SIZE,
  type TelegramActor,
  type TelegramAttachment,
  type TelegramEvent,
  type TelegramSession,
} from "../types/TelegramFlow.type"
import { toAssistanceCountry } from "./AssistanceContract"
import type { TelegramChatBotService } from "./ChatBot.service"
import { TelegramFlowRenderer } from "./TelegramFlowRenderer"
import type { TelegramAccess } from "./TelegramAccess.service"
import type { TelegramLanguage } from "./TelegramLanguage.service"
import type {
  TelegramSessionStore,
  TelegramSessionTransaction,
} from "./TelegramSession.service"
import type { TelegramFinancialCatalogs } from "./chatbot/FinancialTools"

export type TelegramFlowBot = Pick<
  TelegramChatBotService,
  "sendMainMenu" | "sendTelegramMessage" | "sendOptions" | "answerCallbackQuery"
>

type FlowText = ReturnType<typeof telegramFlowText>

export class TelegramFlowService {
  private readonly renderer: TelegramFlowRenderer

  constructor(
    private readonly sessions: TelegramSessionStore,
    private readonly access: TelegramAccess,
    private readonly language: TelegramLanguage,
    private readonly catalogs: TelegramFinancialCatalogs,
    private readonly bot: TelegramFlowBot,
    private readonly dispatch: (session: TelegramSession) => Promise<void>
  ) {
    this.renderer = new TelegramFlowRenderer(bot)
  }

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
      const session = await transaction.read()
      // The linked user language (member settings, then church) is the source
      // of truth. It is resolved on every update so a language change or a
      // stale session never keeps the conversation in the wrong language.
      const { lang, country } = (await this.language.resolve({
        churchId: actor.churchId,
        memberId: actor.memberId,
      })) ?? { lang: event.lang, country: "BR" }

      if (session && session.lang !== lang) session.lang = lang
      if (session && session.country !== country) session.country = country

      await this.handle(transaction, session, event, actor, lang, country)
    })
  }

  private async handle(
    transaction: TelegramSessionTransaction,
    session: TelegramSession | undefined,
    event: TelegramEvent,
    actor: TelegramActor,
    lang: string,
    country: string
  ): Promise<void> {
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
    if (session && !isActionAvailable(session.action)) {
      await transaction.clear()
      await menu(text.notAvailable)
      return
    }
    if (!session) {
      await this.startSession(transaction, event, actor, lang, country, menu)
      return
    }
    if (command === "cancel") {
      await transaction.clear()
      await menu(text.cancelled)
      return
    }
    if (session.ready) {
      await this.finalize(session, transaction)
      return
    }

    await this.advance(session, event, transaction, text)
  }

  private async startSession(
    transaction: TelegramSessionTransaction,
    event: TelegramEvent,
    actor: TelegramActor,
    lang: string,
    country: string,
    menu: (message: string) => Promise<void>
  ): Promise<void> {
    if (event.callback) {
      await menu(telegramFlowText(lang).expired)
      return
    }

    const text = telegramFlowText(lang)
    const action = resolveTelegramMenuAction(event.text ?? "", lang)
    if (!action || action === "HELP") {
      await menu(action === "HELP" ? text.help : text.welcome)
      return
    }
    if (!(await this.access.can(actor, action))) {
      await menu(text.forbidden)
      return
    }
    if (!isActionAvailable(action)) {
      await menu(text.notAvailable)
      return
    }
    if (action === "PURCHASE" && !toAssistanceCountry(country)) {
      await menu(text.unsupportedRegion)
      return
    }

    const session: TelegramSession = {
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
    await this.renderer.render(session)
  }

  private async advance(
    session: TelegramSession,
    event: TelegramEvent,
    transaction: TelegramSessionTransaction,
    text: FlowText
  ): Promise<void> {
    const step = currentStepDefinition(session)

    if (event.callback) {
      await this.handleCallback(session, event, transaction, text)
      return
    }
    if (step.kind === "text" && event.text) {
      await this.handleDescription(session, step, event, transaction, text)
      return
    }
    if (step.kind === "attachments" && event.attachment) {
      await this.handleAttachment(
        session,
        event.attachment,
        event,
        transaction,
        text
      )
      return
    }
    await this.renderer.render(session)
  }

  private async handleCallback(
    session: TelegramSession,
    event: TelegramEvent,
    transaction: TelegramSessionTransaction,
    text: FlowText
  ): Promise<void> {
    const value = parseCallback(session, event.callback?.data)
    if (!value) {
      await this.renderer.render(session)
      return
    }
    if (value === "cancel") {
      await transaction.clear()
      await this.bot.sendMainMenu({
        chatId: session.chatId,
        lang: session.lang,
        message: text.cancelled,
      })
      return
    }

    const step = currentStepDefinition(session)
    if (step.kind === "attachments") {
      if (value === "finish" && isComplete(session)) {
        session.ready = true
        await transaction.save(session)
        await this.finalize(session, transaction)
        return
      }
      await this.renderer.render(session)
      return
    }
    if (step.kind !== "catalog") {
      await this.renderer.render(session)
      return
    }

    if (value === "next" || value === "previous") {
      const page = session.page + (value === "next" ? 1 : -1)
      if (page >= 0 && page * PAGE_SIZE < session.options.length) {
        session.page = page
        session.revision++
        await transaction.save(session)
      }
      await this.renderer.render(session)
      return
    }
    if (!/^\d+$/.test(value)) {
      await this.renderer.render(session)
      return
    }
    await this.selectCatalogOption(
      session,
      step,
      Number(value),
      event,
      transaction
    )
  }

  private async selectCatalogOption(
    session: TelegramSession,
    step: CatalogStepDefinition,
    index: number,
    event: TelegramEvent,
    transaction: TelegramSessionTransaction
  ): Promise<void> {
    const option = session.options[index]
    const onPage =
      index >= session.page * PAGE_SIZE &&
      index < (session.page + 1) * PAGE_SIZE
    if (!option || !onPage) {
      await this.renderer.render(session)
      return
    }

    const active = await this.catalogs.list(
      session.churchId,
      session.action,
      step.key
    )
    if (!active.some((item) => item.id === option.id)) {
      session.options = active
      session.page = 0
      session.revision++
      await transaction.save(session)
      await this.renderer.render(session)
      return
    }

    writeStepValue(session, step, option.id)
    await this.enterNextStep(session, event.messageId)
    await transaction.save(session)
    await this.renderer.render(session)
  }

  private async handleDescription(
    session: TelegramSession,
    step: TextStepDefinition,
    event: TelegramEvent,
    transaction: TelegramSessionTransaction,
    text: FlowText
  ): Promise<void> {
    const description = event.text?.trim() ?? ""
    if (
      resolveTelegramMenuAction(description, session.lang) ||
      description.startsWith("/")
    ) {
      await this.renderer.render(session)
      return
    }
    if (
      description.length < step.minLength ||
      description.length > step.maxLength
    ) {
      await this.bot.sendTelegramMessage(
        session.chatId,
        text.descriptionInvalid
      )
      await this.renderer.render(session)
      return
    }

    writeStepValue(session, step, description)
    await this.enterNextStep(session, event.messageId)
    await transaction.save(session)
    await this.renderer.render(session)
  }

  private async handleAttachment(
    session: TelegramSession,
    attachment: TelegramAttachment,
    event: TelegramEvent,
    transaction: TelegramSessionTransaction,
    text: FlowText
  ): Promise<void> {
    const duplicate = session.data.attachments.some(
      (file) => file.messageId === event.messageId
    )
    if (appendAttachment(session, attachment)) {
      await transaction.save(session)
    } else if (!duplicate) {
      await this.bot.sendTelegramMessage(session.chatId, text.invalid)
    }
    await this.renderer.render(session)
  }

  private async enterNextStep(
    session: TelegramSession,
    messageId: number
  ): Promise<void> {
    session.stepIndex++
    session.revision++
    session.page = 0
    if (currentStepDefinition(session).kind === "attachments") {
      session.attachmentAfterMessageId = messageId
    }
    await this.loadOptions(session)
  }

  private async loadOptions(session: TelegramSession): Promise<void> {
    const step = currentStepDefinition(session)
    session.options =
      step.kind === "catalog"
        ? await this.catalogs.list(session.churchId, session.action, step.key)
        : []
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
