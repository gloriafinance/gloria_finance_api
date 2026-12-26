import {
  stepPrompt,
  telegramFlowText,
} from "../localization/TelegramFlow.localization"
import {
  callbackData,
  currentStepDefinition,
  isComplete,
} from "../types/TelegramFlow.definition"
import { PAGE_SIZE, type TelegramSession } from "../types/TelegramFlow.type"
import type { InlineKeyboard, TelegramChatBotService } from "./ChatBot.service"

/**
 * Renders the current conversation step. It never mutates the session.
 */
export class TelegramFlowRenderer {
  constructor(
    private readonly bot: Pick<TelegramChatBotService, "sendOptions">
  ) {}

  async render(session: TelegramSession): Promise<void> {
    const step = currentStepDefinition(session)
    const text = telegramFlowText(session.lang)
    const button = (label: string, value: string) => ({
      text: label,
      callback_data: callbackData(session, value),
    })
    let message = stepPrompt(step.key, session.lang, session.action)
    const keyboard: InlineKeyboard = []

    if (step.kind === "attachments") {
      message += "\n" + text.count + " " + session.data.attachments.length
      if (isComplete(session)) keyboard.push([button(text.finish, "finish")])
    } else if (step.kind === "incomeDateChoice") {
      keyboard.push([
        button(text.incomeToday, "today"),
        button(text.incomeOtherDate, "other-date"),
      ])
    } else if (step.kind === "catalog") {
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
}
