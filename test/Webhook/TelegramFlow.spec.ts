import { describe, it, expect } from "bun:test"
import { TelegramFlowService, type TelegramFlowBot } from "@/package/telegram/services/TelegramFlow.service"
import type { TelegramSessionStore } from "@/package/telegram/services/TelegramSession.service"
import {
  callbackData, currentStep, type TelegramActor, type TelegramEvent, type TelegramSession,
} from "@/package/telegram/types/TelegramFlow.type"
import { toTelegramEvent } from "@/package/telegram/types/TelegramUpdate.type"
import { getTelegramMainMenuOptions } from "@/package/telegram/localization/TelegramLinkReply.localization"

const actor: TelegramActor = { churchId: "church-1", userId: "user-1", chatId: "100", telegramUserId: "100" }

function fixture(allowed = true) {
  let session: TelegramSession | undefined
  let count = 0
  const seen = new Set<number>()
  const dispatched: TelegramSession[] = []
  const menu: string[] = []
  const store: TelegramSessionStore = {
    async run(_actor, id, handler) {
      if (seen.has(id)) return
      await handler({
        read: async () => session && structuredClone(session),
        save: async next => { session = structuredClone(next) },
        clear: async () => { session = undefined },
      })
      seen.add(id)
    },
  }
  const bot: TelegramFlowBot = {
    async sendMainMenu(input) { menu.push(input.message) },
    async sendTelegramMessage() {},
    async sendOptions() {},
    async answerCallbackQuery() {},
  }
  const service = new TelegramFlowService(store, {
    resolve: async () => actor, can: async () => allowed,
  }, {
    list: async (churchId, _action, step) => {
      expect(churchId).toBe(actor.churchId)
      return [{ id: step + "-1", label: step }]
    },
  }, bot, async value => { dispatched.push(structuredClone(value)) })
  const send = (event: Partial<TelegramEvent>) => {
    count++
    return service.execute({
      chatId: actor.chatId, telegramUserId: actor.telegramUserId,
      lang: "es", updateId: count, messageId: count, ...event,
    })
  }
  const click = (value: string) => send({
    callback: { id: "cb", data: callbackData(session!, value) },
  })
  return { send, click, get session() { return session }, dispatched, menu }
}

describe("Telegram financial conversation", () => {
  it("selects the largest variant of a photo, not multiple files", () => {
    const event = toTelegramEvent({
      update_id: 1, message: {
        message_id: 10, chat: { id: 100, type: "private" }, from: { id: 100 },
        photo: [
          { file_id: "large", width: 900, height: 1200 },
          { file_id: "small", width: 90, height: 120 },
        ],
      },
    })
    expect(event?.attachment?.fileId).toBe("large")
  })

  it("ignores group updates", () => {
    expect(toTelegramEvent({ update_id: 2, message: {
      message_id: 2, chat: { id: 100, type: "group" }, from: { id: 100 },
    } })).toBeUndefined()
  })

  it("collects purchase cost center, account and multiple files before dispatch", async () => {
    const f = fixture()
    await f.send({ text: getTelegramMainMenuOptions("es").options[0]!.text })
    expect(currentStep(f.session!)).toBe("COST_CENTER")
    const stale = callbackData(f.session!, "0")
    await f.click("0")
    expect(currentStep(f.session!)).toBe("AVAILABILITY_ACCOUNT")
    await f.send({ callback: { id: "old", data: stale } })
    expect(currentStep(f.session!)).toBe("AVAILABILITY_ACCOUNT")
    await f.click("0")
    expect(currentStep(f.session!)).toBe("ATTACHMENTS")
    await f.send({ messageId: 20, attachment: { fileId: "one", mimeType: "image/jpeg", messageId: 20 } })
    await f.send({ messageId: 20, attachment: { fileId: "one", mimeType: "image/jpeg", messageId: 20 } })
    await f.send({ messageId: 21, attachment: { fileId: "two", mimeType: "application/pdf", messageId: 21 } })
    expect(f.session?.data.attachments.length).toBe(2)
    expect(f.dispatched.length).toBe(0)
    const finish = callbackData(f.session!, "finish")
    await f.click("finish")
    expect(f.session).toBeUndefined()
    expect(f.dispatched.length).toBe(1)
    expect(f.dispatched[0]?.data).toMatchObject({
      costCenterId: "COST_CENTER-1", availabilityAccountId: "AVAILABILITY_ACCOUNT-1",
    })
    await f.send({ callback: { id: "repeat", data: finish } })
    expect(f.dispatched.length).toBe(1)
  })

  it("supports cancellation without dispatching", async () => {
    const f = fixture()
    await f.send({ text: getTelegramMainMenuOptions("es").options[0]!.text })
    await f.click("cancel")
    expect(f.session).toBeUndefined()
    expect(f.dispatched).toHaveLength(0)
  })

  it("does not start an operation without the required permissions", async () => {
    const f = fixture(false)
    await f.send({ text: getTelegramMainMenuOptions("es").options[0]!.text })
    expect(f.session).toBeUndefined()
    expect(f.dispatched).toHaveLength(0)
  })

  it("recognizes a menu rendered in a different language", async () => {
    const f = fixture()
    await f.send({ text: getTelegramMainMenuOptions("pt-BR").options[1]!.text })
    expect(f.session?.action).toBe("REGISTER_INCOME")
  })

  it("starts income with concept selection", async () => {
    const f = fixture()
    await f.send({ text: getTelegramMainMenuOptions("es").options[1]!.text })
    expect(currentStep(f.session!)).toBe("FINANCIAL_CONCEPT")
    await f.click("0")
    expect(currentStep(f.session!)).toBe("AVAILABILITY_ACCOUNT")
  })
})

