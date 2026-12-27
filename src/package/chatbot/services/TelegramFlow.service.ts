import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import { Logger } from "@/Shared/adapter"
import {
  isValidIncomeTimezone,
  parseIncomeAmount,
  parseIncomeDate,
} from "../types/TelegramIncomeValues"
import {
  getTelegramReplyCatalog,
  resolveTelegramMenuAction,
} from "../localization/TelegramLinkReply.localization"
import {
  telegramFlowText,
  telegramManualConceptSelectionMessage,
} from "../localization/TelegramFlow.localization"
import {
  canAppendAttachment,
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
  type TelegramAction,
  type TelegramActor,
  type TelegramAttachment,
  type TelegramEvent,
  type TelegramSession,
} from "../types/TelegramFlow.type"
import {
  isAssistanceOperation,
  toAssistanceCountry,
} from "./AssistanceContract"
import type { TelegramChatBotService, InlineKeyboard } from "./ChatBot.service"
import { logErrorMessage, telegramLogContext } from "./TelegramLogContext"
import { TelegramFlowRenderer } from "./TelegramFlowRenderer"
import { validateTelegramIncomeReceipt } from "./TelegramReceiptStorage"
import type { TelegramAccess } from "./TelegramAccess.service"
import type { TelegramLanguage } from "./TelegramLanguage.service"
import type {
  TelegramSessionStore,
  TelegramSessionTransaction,
} from "./TelegramSession.service"
import type { TelegramFinancialCatalogs } from "./chatbot/FinancialTools"
import { validateGloriaAssistanceResponse } from "./GloriaAssistance.client"
import {
  parseTelegramAssistanceState,
  persistTelegramResolvedSelection,
  telegramAssistanceStateKey,
  type TelegramAssistanceCache,
} from "./TelegramAssistanceState"
import {
  TelegramPendingOperationService,
  type TelegramPendingOperationStore,
  buildPendingConceptKeyboard,
  classifyPendingConceptCallback,
  getPendingOperationSessionId,
} from "./TelegramPendingOperation.service"
import type { TelegramPendingOperation } from "../types/TelegramPendingOperation.type"

export type TelegramFlowBot = Pick<
  TelegramChatBotService,
  | "sendMainMenu"
  | "sendTelegramMessage"
  | "sendOptions"
  | "answerCallbackQuery"
  | "downloadFile"
> & {
  editMessageReplyMarkup?: (
    chatId: string,
    messageId: number,
    keyboard?: InlineKeyboard
  ) => Promise<void>
}

type FlowText = ReturnType<typeof telegramFlowText>

export class TelegramFlowService {
  private readonly logger = Logger(TelegramFlowService.name)
  private readonly renderer: TelegramFlowRenderer
  private readonly dispatchRegistration: (
    operation: TelegramPendingOperation,
    lang: string
  ) => Promise<void>
  private readonly actionAvailable: (action: TelegramAction) => boolean

  constructor(
    private readonly sessions: TelegramSessionStore,
    private readonly access: TelegramAccess,
    private readonly language: TelegramLanguage,
    private readonly catalogs: TelegramFinancialCatalogs,
    private readonly bot: TelegramFlowBot,
    private readonly dispatch: (session: TelegramSession) => Promise<void>,
    private readonly pendingOperations: TelegramPendingOperationStore = TelegramPendingOperationService.getInstance(),
    dispatchRegistration: (
      operation: TelegramPendingOperation,
      lang: string
    ) => Promise<void>,
    actionAvailable: (action: TelegramAction) => boolean = isActionAvailable,
    private readonly assistanceCache?: TelegramAssistanceCache
  ) {
    this.dispatchRegistration = dispatchRegistration
    this.actionAvailable = actionAvailable
    this.renderer = new TelegramFlowRenderer(bot)
  }

  async execute(event: TelegramEvent): Promise<void> {
    this.logger.debug("telegram.flow.update", {
      updateId: event.updateId,
      chatId: event.chatId,
      telegramUserId: event.telegramUserId,
      kind: event.callback
        ? "callback"
        : event.attachment
          ? "attachment"
          : "text",
    })

    const actor = await this.access.resolve(event.chatId, event.telegramUserId)
    if (event.callback) {
      // A stale callback acknowledgement must not prevent processing an update.
      await this.bot
        .answerCallbackQuery(event.callback.id)
        .catch(() => undefined)
    }
    if (!actor) {
      this.logger.info("telegram.flow.unlinked_user", {
        chatId: event.chatId,
        telegramUserId: event.telegramUserId,
        updateId: event.updateId,
      })
      await this.bot.sendTelegramMessage(
        event.chatId,
        getTelegramReplyCatalog(event.lang).missingToken
      )
      return
    }

    const pendingSessionId = getPendingOperationSessionId(event.callback?.data)
    if (pendingSessionId) {
      const { lang } = (await this.language.resolve({
        churchId: actor.churchId,
        memberId: actor.memberId,
      })) ?? { lang: event.lang }
      await this.handlePendingConceptCallback(
        actor,
        event,
        pendingSessionId,
        lang
      )
      return
    }

    await this.sessions.run(actor, event.updateId, async (transaction) => {
      const session = await transaction.read()
      // The linked user language (member settings, then church) is the source
      // of truth. It is resolved on every update so a language change or a
      // stale session never keeps the conversation in the wrong language.
      const locale = await this.language.resolve({
        churchId: actor.churchId,
        memberId: actor.memberId,
      })
      const { lang, country } = locale ?? { lang: event.lang, country: "BR" }

      if (session && session.lang !== lang) session.lang = lang
      if (session && session.country !== country) session.country = country

      await this.handle(
        transaction,
        session,
        event,
        actor,
        lang,
        country,
        locale?.timezone
      )
    })
  }

  private async handle(
    transaction: TelegramSessionTransaction,
    session: TelegramSession | undefined,
    event: TelegramEvent,
    actor: TelegramActor,
    lang: string,
    country: string,
    timezone?: string
  ): Promise<void> {
    const text = telegramFlowText(lang)
    const menu = (message: string) =>
      this.bot.sendMainMenu({ chatId: actor.chatId, lang, message })
    const command = /^\/(start|cancel)(?:@[a-z0-9_]+)?$/.exec(
      event.text?.trim().toLowerCase() ?? ""
    )?.[1]

    if (command === "start") {
      this.logger.info("telegram.flow.reset", {
        chatId: actor.chatId,
        telegramUserId: actor.telegramUserId,
        reason: "start",
      })
      await transaction.clear()
      await menu(text.welcome)
      return
    }
    if (session && !(await this.access.can(actor, session.action))) {
      this.logger.warn("telegram.flow.rejected", {
        ...telegramLogContext(session),
        reason: "permission_revoked",
      })
      await transaction.clear()
      await menu(text.forbidden)
      return
    }
    if (session && !this.actionAvailable(session.action)) {
      this.logger.warn("telegram.flow.rejected", {
        ...telegramLogContext(session),
        reason: "action_unavailable",
      })
      await transaction.clear()
      await menu(text.notAvailable)
      return
    }
    if (!session) {
      await this.startSession(
        transaction,
        event,
        actor,
        lang,
        country,
        menu,
        timezone
      )
      return
    }
    if (command === "cancel") {
      this.logger.info("telegram.flow.cancelled", {
        ...telegramLogContext(session),
        reason: "command",
      })
      await transaction.clear()
      await menu(text.cancelled)
      return
    }
    if (
      session.action === "INCOME" &&
      (!timezone || !toAssistanceCountry(country))
    ) {
      await transaction.clear()
      await menu(text.unsupportedRegion)
      return
    }
    if (session.ready) {
      if (session.action === "INCOME" && event.callback) {
        if (parseCallback(session, event.callback.data) === "cancel") {
          await transaction.clear()
          await menu(text.cancelled)
        }
        return
      }
      if (
        session.action === "INCOME" &&
        event.text?.trim() !== session.data.description
      )
        return
      await this.finalize(session, transaction)
      return
    }

    await this.advance(session, event, transaction, text, timezone)
  }

  private async startSession(
    transaction: TelegramSessionTransaction,
    event: TelegramEvent,
    actor: TelegramActor,
    lang: string,
    country: string,
    menu: (message: string) => Promise<void>,
    timezone?: string
  ): Promise<void> {
    if (event.callback) {
      this.logger.debug("telegram.flow.callback_expired", {
        chatId: actor.chatId,
        updateId: event.updateId,
      })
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
      this.logger.warn("telegram.flow.rejected", {
        chatId: actor.chatId,
        action,
        reason: "permission_revoked",
      })
      await menu(text.forbidden)
      return
    }
    if (!this.actionAvailable(action)) {
      this.logger.warn("telegram.flow.rejected", {
        chatId: actor.chatId,
        action,
        reason: "action_unavailable",
      })
      await menu(text.notAvailable)
      return
    }
    if (
      (isAssistanceOperation(action) && !toAssistanceCountry(country)) ||
      (action === "INCOME" && !timezone)
    ) {
      this.logger.warn("telegram.flow.rejected", {
        chatId: actor.chatId,
        action,
        country,
        reason: "unsupported_region",
      })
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
    this.logger.info("telegram.flow.started", telegramLogContext(session))
    await this.renderer.render(session)
  }

  private async advance(
    session: TelegramSession,
    event: TelegramEvent,
    transaction: TelegramSessionTransaction,
    text: FlowText,
    timezone?: string
  ): Promise<void> {
    const step = currentStepDefinition(session)

    if (event.callback) {
      await this.handleCallback(session, event, transaction, text, timezone)
      return
    }
    if (
      session.action === "INCOME" &&
      event.attachment &&
      step.kind !== "attachments"
    ) {
      const received = session.data.attachments[0]
      if (received?.messageId !== event.attachment.messageId) {
        await this.bot.sendTelegramMessage(
          session.chatId,
          session.data.incomeMode === "CASH"
            ? text.incomeCashAttachment
            : text.invalid
        )
      }
      await this.renderer.render(session)
      return
    }
    if (step.kind === "incomeAmount" && event.text !== undefined) {
      const amount = parseIncomeAmount(event.text, session.lang)
      if (amount) {
        session.data.receivedAmount = amount
        await this.enterNextStep(session, event.messageId)
        await transaction.save(session)
      } else {
        await this.bot.sendTelegramMessage(
          session.chatId,
          text.incomeAmountInvalid
        )
      }
      await this.renderer.render(session)
      return
    }
    if (step.kind === "incomeDate" && timezone && event.text !== undefined) {
      await this.handleIncomeDate(
        session,
        event,
        transaction,
        text,
        timezone,
        event.text
      )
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
    text: FlowText,
    timezone?: string
  ): Promise<void> {
    const value = parseCallback(session, event.callback?.data)
    if (!value) {
      this.logger.debug("telegram.flow.callback_ignored", {
        ...telegramLogContext(session),
        reason: "stale_or_invalid",
      })
      await this.renderer.render(session)
      return
    }
    if (value === "cancel") {
      this.logger.info("telegram.flow.cancelled", {
        ...telegramLogContext(session),
        reason: "button",
      })
      await transaction.clear()
      await this.bot.sendMainMenu({
        chatId: session.chatId,
        lang: session.lang,
        message: text.cancelled,
      })
      return
    }

    const step = currentStepDefinition(session)
    if (step.kind === "incomeDateChoice" && timezone) {
      if (value === "today") {
        await this.handleIncomeDate(session, event, transaction, text, timezone)
        return
      }
      if (value === "other-date") {
        await this.enterNextStep(session, event.messageId)
        await transaction.save(session)
      }
      await this.renderer.render(session)
      return
    }
    if (step.kind === "attachments") {
      if (
        session.action !== "INCOME" &&
        value === "finish" &&
        isComplete(session)
      ) {
        this.logger.info("telegram.flow.finish_requested", {
          ...telegramLogContext(session),
          attachments: session.data.attachments.length,
        })
        session.ready = true
        await transaction.save(session)
        await this.finalize(session, transaction)
        return
      }
      if (value === "finish") {
        this.logger.debug("telegram.flow.finish_ignored", {
          ...telegramLogContext(session),
          reason: "incomplete",
        })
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
        this.logger.debug("telegram.flow.page_changed", {
          ...telegramLogContext(session),
          page: session.page,
        })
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
      this.logger.debug("telegram.flow.catalog_ignored", {
        ...telegramLogContext(session),
        step: step.key,
        reason: "option_not_visible",
      })
      await this.renderer.render(session)
      return
    }

    const active = await this.catalogs.list(
      session.churchId,
      session.action,
      step.key
    )
    const selected = active.find((item) => item.id === option.id)
    if (
      !selected ||
      (session.action === "INCOME" &&
        selected.incomeMode !== "CASH" &&
        selected.incomeMode !== "BANK")
    ) {
      this.logger.warn("telegram.flow.catalog_refreshed", {
        ...telegramLogContext(session),
        step: step.key,
        reason: "option_inactive",
      })
      session.options = active
      session.page = 0
      session.revision++
      await transaction.save(session)
      if (session.action === "INCOME") {
        await this.bot.sendTelegramMessage(
          session.chatId,
          telegramFlowText(session.lang).rejected
        )
      }
      await this.renderer.render(session)
      return
    }

    if (session.action === "INCOME")
      session.data.incomeMode = selected.incomeMode
    writeStepValue(session, step, selected.id)
    await this.enterNextStep(session, event.messageId)
    await transaction.save(session)
    this.logger.debug("telegram.flow.step_completed", {
      ...telegramLogContext(session),
      step: step.key,
      optionId: option.id,
      nextStep: currentStepDefinition(session).key,
    })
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
      this.logger.debug("telegram.flow.description_ignored", {
        ...telegramLogContext(session),
        reason: "menu_or_command",
      })
      await this.renderer.render(session)
      return
    }
    if (
      description.length < step.minLength ||
      description.length > step.maxLength
    ) {
      this.logger.debug("telegram.flow.description_rejected", {
        ...telegramLogContext(session),
        reason: "length",
        length: description.length,
      })
      await this.bot.sendTelegramMessage(
        session.chatId,
        session.action === "INCOME"
          ? text.incomeDescriptionInvalid
          : text.descriptionInvalid
      )
      await this.renderer.render(session)
      return
    }

    writeStepValue(session, step, description)
    if (session.action === "INCOME") {
      if (!isComplete(session))
        throw new Error("Telegram session is incomplete")
      session.ready = true
      await transaction.save(session)
      await this.finalize(session, transaction)
      return
    }
    await this.enterNextStep(session, event.messageId)
    await transaction.save(session)
    this.logger.debug("telegram.flow.step_completed", {
      ...telegramLogContext(session),
      step: "DESCRIPTION",
      descriptionLength: description.length,
      nextStep: currentStepDefinition(session).key,
    })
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
    if (canAppendAttachment(session, attachment)) {
      if (session.action === "INCOME") {
        try {
          const { data } = await this.bot.downloadFile(attachment)
          await validateTelegramIncomeReceipt(
            Buffer.from(data, "base64"),
            attachment.mimeType
          )
        } catch (error) {
          this.logger.warn("telegram.flow.receipt_rejected", {
            ...telegramLogContext(session),
            error: logErrorMessage(error),
          })
          await this.bot.sendTelegramMessage(session.chatId, text.invalid)
          await this.renderer.render(session)
          return
        }
      }
      session.data.attachments.push(attachment)
      if (session.action === "INCOME") {
        await this.enterNextStep(session, event.messageId)
      } else {
        session.revision++
      }
      await transaction.save(session)
      this.logger.debug("telegram.flow.attachment_added", {
        ...telegramLogContext(session),
        count: session.data.attachments.length,
        mimeType: attachment.mimeType,
        bytes: attachment.fileSize ?? null,
      })
    } else if (!duplicate) {
      this.logger.debug("telegram.flow.attachment_rejected", {
        ...telegramLogContext(session),
        reason: "invalid",
        mimeType: attachment.mimeType,
        bytes: attachment.fileSize ?? null,
        count: session.data.attachments.length,
      })
      await this.bot.sendTelegramMessage(session.chatId, text.invalid)
    }
    await this.renderer.render(session)
  }

  private async handleIncomeDate(
    session: TelegramSession,
    event: TelegramEvent,
    transaction: TelegramSessionTransaction,
    text: FlowText,
    timezone: string,
    input?: string
  ): Promise<void> {
    let today: string
    if (!isValidIncomeTimezone(timezone)) {
      this.logger.warn("telegram.flow.income_timezone_invalid", {
        ...telegramLogContext(session),
        timezone,
      })
      await this.bot.sendTelegramMessage(
        session.chatId,
        text.incomeTimezoneInvalid
      )
      await this.renderer.render(session)
      return
    }

    try {
      today = new Intl.DateTimeFormat("sv-SE", {
        timeZone: timezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date())
    } catch (error) {
      this.logger.warn("telegram.flow.income_timezone_invalid", {
        ...telegramLogContext(session),
        timezone,
        error: logErrorMessage(error),
      })
      await this.bot.sendTelegramMessage(
        session.chatId,
        text.incomeTimezoneInvalid
      )
      await this.renderer.render(session)
      return
    }
    const date =
      input === undefined ? today : parseIncomeDate(input, session.lang)
    if (!date || date > today) {
      await this.bot.sendTelegramMessage(session.chatId, text.incomeDateInvalid)
    } else {
      session.data.receivedDate = date
      // A Today selection supplies the date without entering the manual step.
      if (input === undefined) session.stepIndex++
      await this.enterNextStep(session, event.messageId)
      await transaction.save(session)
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
    this.logger.info("telegram.flow.completed", {
      ...telegramLogContext(session),
      attachments: session.data.attachments.length,
      descriptionLength: session.data.description?.trim().length ?? 0,
    })
    try {
      await this.dispatch(session)
    } catch (error) {
      this.logger.error("telegram.flow.dispatch_failed", {
        ...telegramLogContext(session),
        error: logErrorMessage(error),
      })
      throw error
    }
    await transaction.clear()
    await this.bot.sendMainMenu({
      chatId: session.chatId,
      lang: session.lang,
      message:
        session.action === "INCOME"
          ? telegramFlowText(session.lang).incomeComplete
          : telegramFlowText(session.lang).queued,
    })
  }

  private async handlePendingConceptCallback(
    actor: TelegramActor,
    event: TelegramEvent,
    sessionId: string,
    lang: string
  ): Promise<void> {
    const text = telegramFlowText(lang)
    let operationToDispatch: TelegramPendingOperation | undefined
    let shouldInvalidateButtons = false
    try {
      await this.pendingOperations.run(sessionId, async (pending, save) => {
        if (!pending) {
          const recovered = await this.recoverResolvedIncomeSelection(
            actor,
            sessionId,
            event
          )
          if (recovered) {
            if (!(await this.access.can(actor, recovered.operationType))) {
              this.logger.warn(
                "telegram.pending_operation.permission_revoked",
                {
                  sessionId,
                  userId: actor.userId,
                  action: recovered.operationType,
                }
              )
              await this.bot.sendTelegramMessage(actor.chatId, text.forbidden)
              return
            }
            if (!this.actionAvailable(recovered.operationType)) {
              this.logger.warn(
                "telegram.pending_operation.action_unavailable",
                {
                  sessionId,
                  action: recovered.operationType,
                }
              )
              await this.bot.sendTelegramMessage(
                actor.chatId,
                text.notAvailable
              )
              return
            }
            this.logger.info(
              "telegram.pending_operation.recovered_from_assistance_state",
              { sessionId, conceptId: recovered.selectedFinancialConcept?.id }
            )
            if (this.bot.editMessageReplyMarkup) {
              shouldInvalidateButtons = true
            }
            operationToDispatch = recovered
            return
          }
          this.logger.info("telegram.pending_operation.not_found_or_expired", {
            sessionId,
            chatId: actor.chatId,
          })
          await this.bot.sendTelegramMessage(actor.chatId, text.expired)
          return
        }

        // 2. Verificar que pertenece a la iglesia, usuario y chat correspondientes
        if (
          pending.churchId !== actor.churchId ||
          pending.userId !== actor.userId ||
          pending.chatId !== actor.chatId ||
          pending.telegramUserId !== actor.telegramUserId
        ) {
          this.logger.warn("telegram.pending_operation.actor_mismatch", {
            sessionId,
            actorChurchId: actor.churchId,
            actorUserId: actor.userId,
            actorChatId: actor.chatId,
            actorTelegramUserId: actor.telegramUserId,
            operationChurchId: pending.churchId,
            operationUserId: pending.userId,
            operationChatId: pending.chatId,
            operationTelegramUserId: pending.telegramUserId,
          })
          return
        }

        if (
          pending.sessionId !== sessionId ||
          !pending.assistanceResponse ||
          pending.assistanceResponse.operationType !== pending.operationType
        ) {
          this.logger.warn("telegram.pending_operation.type_mismatch", {
            sessionId,
            operationType: pending.operationType,
            responseOperationType: pending.assistanceResponse?.operationType,
          })
          return
        }

        // 4. Revalidar los permisos del usuario
        if (!(await this.access.can(actor, pending.operationType))) {
          this.logger.warn("telegram.pending_operation.permission_revoked", {
            sessionId,
            userId: actor.userId,
            action: pending.operationType,
          })
          await this.bot.sendTelegramMessage(actor.chatId, text.forbidden)
          return
        }

        if (!this.actionAvailable(pending.operationType)) {
          this.logger.warn("telegram.pending_operation.action_unavailable", {
            sessionId,
            action: pending.operationType,
          })
          await this.bot.sendTelegramMessage(actor.chatId, text.notAvailable)
          return
        }

        const callback = classifyPendingConceptCallback(
          pending,
          event.callback?.data
        )
        if (callback.kind === "invalid") {
          this.logger.debug("telegram.pending_operation.callback_invalid", {
            sessionId,
            revision: pending.revision,
          })
          return
        }

        // Permitir recuperar la confirmación de una operación RESOLVED o CANCELLED sin repetir la transición
        if (pending.status === "RESOLVED") {
          this.logger.debug("telegram.pending_operation.already_resolved", {
            sessionId,
          })
          await this.persistResolvedSelectionEvidence(pending)
          if (this.bot.editMessageReplyMarkup) {
            shouldInvalidateButtons = true
          }
          operationToDispatch = pending
          return
        }

        if (pending.status === "CANCELLED") {
          this.logger.debug("telegram.pending_operation.already_cancelled", {
            sessionId,
          })
          if (this.bot.editMessageReplyMarkup) {
            await this.bot
              .editMessageReplyMarkup(actor.chatId, event.messageId, [])
              .catch(() => undefined)
          }
          await this.bot.sendTelegramMessage(actor.chatId, text.cancelled)
          return
        }

        // 3. Verificar que la operación continúa vigente para nuevas selecciones
        if (pending.expiresAt && Date.now() > pending.expiresAt) {
          this.logger.info("telegram.pending_operation.expired", {
            sessionId,
          })
          await this.bot.sendTelegramMessage(actor.chatId, text.expired)
          return
        }

        if (callback.kind === "stale") {
          // Recuperación ante callback obsoleto: renderizar el teclado del estado persistido actual sin ejecutar la acción obsoleta
          this.logger.info(
            "telegram.pending_operation.callback_stale_recovering",
            {
              sessionId,
              callbackRevision: callback.revision,
              revision: pending.revision,
            }
          )
          await this.deliverPendingKeyboard(
            actor,
            event.messageId,
            lang,
            pending,
            text
          )
          return
        }

        const value = callback.value

        // Handle Cancel
        if (value === "cancel") {
          this.logger.info("telegram.pending_operation.cancelled", {
            sessionId,
            chatId: actor.chatId,
          })
          pending.status = "CANCELLED"
          pending.updatedAt = Date.now()
          await save(pending)
          if (this.bot.editMessageReplyMarkup) {
            await this.bot
              .editMessageReplyMarkup(actor.chatId, event.messageId, [])
              .catch(() => undefined)
          }
          await this.bot.sendTelegramMessage(actor.chatId, text.cancelled)
          return
        }

        // 5. Consultar nuevamente el catálogo financiero
        const allowedConceptIds = new Set(
          pending.options.map((option) => option.id)
        )
        const activeConcepts = (
          await this.catalogs.list(
            pending.churchId,
            pending.operationType,
            "FINANCIAL_CONCEPT"
          )
        ).filter((concept) => allowedConceptIds.has(concept.id))

        // Handle Pagination: next / previous
        if (value === "next" || value === "previous") {
          const delta = value === "next" ? 1 : -1
          const targetPage = pending.page + delta
          const validPage =
            targetPage >= 0 && targetPage * PAGE_SIZE < activeConcepts.length
              ? targetPage
              : 0
          pending.page = validPage
          pending.revision++
          pending.options = activeConcepts
          pending.updatedAt = Date.now()
          await save(pending)
          await this.deliverPendingKeyboard(
            actor,
            event.messageId,
            lang,
            pending,
            text
          )
          return
        }

        // Handle Selection: index
        const index = Number(value)
        const onPage =
          index >= pending.page * PAGE_SIZE &&
          index < (pending.page + 1) * PAGE_SIZE
        const option = pending.options[index]

        if (!option || !onPage) {
          this.logger.debug("telegram.pending_operation.option_not_on_page", {
            sessionId,
            index,
            page: pending.page,
          })
          await this.deliverPendingKeyboard(
            actor,
            event.messageId,
            lang,
            pending,
            text
          )
          return
        }

        // 6. Verificar que el concepto seleccionado continúa activo y corresponde al tipo de operación
        const matchedActive = activeConcepts.find((c) => c.id === option.id)
        if (!matchedActive) {
          this.logger.warn("telegram.pending_operation.concept_inactive", {
            sessionId,
            conceptId: option.id,
          })
          pending.options = activeConcepts
          pending.page = 0
          pending.revision++
          pending.updatedAt = Date.now()
          await save(pending)
          await this.deliverPendingKeyboard(
            actor,
            event.messageId,
            lang,
            pending,
            text
          )
          return
        }

        // 7. Persistir atómicamente la selección manual
        pending.selectedFinancialConcept = {
          id: matchedActive.id,
          name: matchedActive.label,
        }
        pending.status = "RESOLVED"
        pending.updatedAt = Date.now()
        await save(pending)
        await this.persistResolvedSelectionEvidence(pending)
        operationToDispatch = pending

        this.logger.info("telegram.pending_operation.resolved", {
          sessionId,
          conceptId: matchedActive.id,
          conceptName: matchedActive.label,
        })

        // 8. Invalidar los botones anteriores
        shouldInvalidateButtons = true
      })
      if (operationToDispatch) {
        await this.dispatchRegistration(operationToDispatch, lang)
        if (shouldInvalidateButtons && this.bot.editMessageReplyMarkup) {
          await this.bot
            .editMessageReplyMarkup(actor.chatId, event.messageId, [])
            .catch(() => undefined)
        }
        await this.bot.sendTelegramMessage(
          actor.chatId,
          text.conceptSelected(
            operationToDispatch.selectedFinancialConcept?.name ?? ""
          )
        )
      }
    } catch (error) {
      this.logger.error("telegram.pending_operation.error", {
        sessionId,
        error: logErrorMessage(error),
      })
      throw error
    }
  }

  private async persistResolvedSelectionEvidence(
    pending: TelegramPendingOperation
  ): Promise<void> {
    if (pending.operationType !== "INCOME") return
    if (!this.assistanceCache) {
      throw new Error("Telegram Assistance cache is unavailable")
    }
    await persistTelegramResolvedSelection(
      this.assistanceCache,
      telegramAssistanceStateKey(pending),
      pending
    )
  }

  private async recoverResolvedIncomeSelection(
    actor: TelegramActor,
    sessionId: string,
    event: TelegramEvent
  ): Promise<TelegramPendingOperation | undefined> {
    if (!this.assistanceCache) return undefined
    let raw: string | null
    try {
      raw = await this.assistanceCache.get(
        telegramAssistanceStateKey({
          churchId: actor.churchId,
          userId: actor.userId,
          sessionId,
        })
      )
    } catch (error) {
      this.logger.warn("telegram.pending_operation.evidence_read_failed", {
        sessionId,
        error: logErrorMessage(error),
      })
      return undefined
    }
    if (!raw) return undefined

    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return undefined
    }
    const state = parseTelegramAssistanceState(parsed)
    if (
      !state ||
      state.kind !== "SUCCESS" ||
      state.notification.action !== "INCOME" ||
      state.notification.deliveryType !== "MANUAL_CONCEPT_PROMPT" ||
      state.notification.sessionId !== sessionId ||
      state.notification.correlationId !== sessionId ||
      state.notification.churchId !== actor.churchId ||
      state.notification.userId !== actor.userId ||
      state.notification.chatId !== actor.chatId ||
      state.notification.telegramUserId !== actor.telegramUserId ||
      (state.notification.memberId ?? undefined) !==
        (actor.memberId ?? undefined)
    ) {
      return undefined
    }
    const pending = state.pendingOperation
    if (
      !pending ||
      pending.operationType !== "INCOME" ||
      pending.status !== "RESOLVED" ||
      !pending.selectedFinancialConcept ||
      pending.sessionId !== sessionId ||
      pending.churchId !== actor.churchId ||
      pending.userId !== actor.userId ||
      pending.chatId !== actor.chatId ||
      pending.telegramUserId !== actor.telegramUserId ||
      (pending.memberId ?? undefined) !== (actor.memberId ?? undefined)
    ) {
      return undefined
    }
    const callback = classifyPendingConceptCallback(
      pending,
      event.callback?.data
    )
    if (callback.kind === "invalid") return undefined
    let result
    try {
      result = validateGloriaAssistanceResponse(
        pending.assistanceResponse,
        "INCOME",
        pending.options.map((option) => option.id),
        pending.incomeMode
      )
    } catch {
      return undefined
    }
    if (
      result.status !== "VALID" ||
      !["UNDEFINED", "ERROR"].includes(result.financialConcept.status) ||
      !isDeepStrictEqual(
        pending.options.map((option) => option.id),
        state.financialConcepts.map((concept) => concept.financialConceptId)
      ) ||
      !pending.options.some(
        (option) => option.id === pending.selectedFinancialConcept?.id
      ) ||
      !state.financialConcepts.some(
        (concept) =>
          concept.financialConceptId === pending.selectedFinancialConcept?.id
      )
    ) {
      return undefined
    }
    return pending
  }

  private async deliverPendingKeyboard(
    actor: TelegramActor,
    messageId: number,
    lang: string,
    pending: TelegramPendingOperation,
    text: FlowText
  ): Promise<void> {
    const keyboard = buildPendingConceptKeyboard(pending, text)
    let promptMessage = telegramManualConceptSelectionMessage(
      lang,
      pending.assistanceResponse
    )
    if (!pending.options.length) {
      promptMessage += "\n" + text.empty
    }
    if (this.bot.editMessageReplyMarkup) {
      try {
        await this.bot.editMessageReplyMarkup(actor.chatId, messageId, keyboard)
        return
      } catch {
        // Fall back to sending a new message with the persisted keyboard.
      }
    }
    await this.bot.sendOptions(actor.chatId, promptMessage, keyboard)
  }
}
