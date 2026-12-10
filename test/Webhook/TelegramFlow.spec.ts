import { describe, it, expect } from "bun:test"
import {
  TelegramFlowService,
  type TelegramFlowBot,
} from "@/package/chatbot/services/TelegramFlow.service"
import type { TelegramSessionStore } from "@/package/chatbot/services/TelegramSession.service"
import {
  callbackData,
  currentStep,
  type TelegramActor,
  type TelegramEvent,
  type TelegramSession,
} from "@/package/chatbot/types/TelegramFlow.type"
import { toTelegramEvent } from "@/package/chatbot/types/TelegramUpdate.type"
import {
  getTelegramMainMenuOptions,
  getTelegramReplyCatalog,
} from "@/package/chatbot/localization/TelegramLinkReply.localization"

const actor: TelegramActor = {
  churchId: "church-1",
  userId: "user-1",
  chatId: "100",
  telegramUserId: "100",
  memberId: "member-1",
}

function fixture(
  options: {
    allowed?: boolean
    linked?: boolean
    lang?: string
    country?: string
  } = {}
) {
  const allowed = options.allowed ?? true
  const linked = options.linked ?? true
  let resolvedLang = Object.hasOwn(options, "lang") ? options.lang : "pt-BR"
  let resolvedCountry = options.country ?? "BR"
  let session: TelegramSession | undefined
  let count = 0
  let languageLookups = 0
  const seen = new Set<number>()
  const dispatched: TelegramSession[] = []
  const menu: string[] = []
  const messages: string[] = []
  const prompts: string[] = []
  const store: TelegramSessionStore = {
    async run(_actor, id, handler) {
      if (seen.has(id)) return
      await handler({
        read: async () => session && structuredClone(session),
        save: async (next) => {
          session = structuredClone(next)
        },
        clear: async () => {
          session = undefined
        },
      })
      seen.add(id)
    },
  }
  const bot: TelegramFlowBot = {
    async sendMainMenu(input) {
      menu.push(input.message)
    },
    async sendTelegramMessage(_chatId, message) {
      messages.push(message)
    },
    async sendOptions(_chatId, text) {
      prompts.push(text)
    },
    async answerCallbackQuery() {},
  }
  const language = {
    resolve: async (subject: { churchId: string; memberId?: string }) => {
      expect(subject).toEqual({
        churchId: actor.churchId,
        memberId: actor.memberId,
      })
      languageLookups++
      if (!resolvedLang) return undefined
      return { lang: resolvedLang, country: resolvedCountry }
    },
  }
  const service = new TelegramFlowService(
    store,
    {
      resolve: async () => (linked ? actor : undefined),
      can: async () => allowed,
    },
    language,
    {
      list: async (churchId, _action, step) => {
        expect(churchId).toBe(actor.churchId)
        return [{ id: step + "-1", label: step }]
      },
    },
    bot,
    async (value) => {
      dispatched.push(structuredClone(value))
    }
  )
  const send = (event: Partial<TelegramEvent>) => {
    count++
    return service.execute({
      chatId: actor.chatId,
      telegramUserId: actor.telegramUserId,
      lang: "es",
      updateId: count,
      messageId: count,
      ...event,
    })
  }
  const click = (value: string) =>
    send({
      callback: { id: "cb", data: callbackData(session!, value) },
    })
  return {
    send,
    click,
    setLang(value: string | undefined) {
      resolvedLang = value
    },
    setCountry(value: string) {
      resolvedCountry = value
    },
    get session() {
      return session
    },
    get languageLookups() {
      return languageLookups
    },
    dispatched,
    menu,
    messages,
    prompts,
  }
}

describe("Telegram financial conversation", () => {
  it("selects the largest variant of a photo, not multiple files", () => {
    const event = toTelegramEvent({
      update_id: 1,
      message: {
        message_id: 10,
        chat: { id: 100, type: "private" },
        from: { id: 100 },
        photo: [
          { file_id: "large", width: 900, height: 1200 },
          { file_id: "small", width: 90, height: 120 },
        ],
      },
    })
    expect(event?.attachment?.fileId).toBe("large")
  })

  it("ignores group updates", () => {
    expect(
      toTelegramEvent({
        update_id: 2,
        message: {
          message_id: 2,
          chat: { id: 100, type: "group" },
          from: { id: 100 },
        },
      })
    ).toBeUndefined()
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
    await f.send({
      messageId: 20,
      attachment: { fileId: "one", mimeType: "image/jpeg", messageId: 20 },
    })
    await f.send({
      messageId: 20,
      attachment: { fileId: "one", mimeType: "image/jpeg", messageId: 20 },
    })
    await f.send({
      messageId: 21,
      attachment: { fileId: "two", mimeType: "application/pdf", messageId: 21 },
    })
    expect(f.session?.data.attachments.length).toBe(2)
    expect(f.dispatched.length).toBe(0)
    const finish = callbackData(f.session!, "finish")
    await f.click("finish")
    expect(f.session).toBeUndefined()
    expect(f.dispatched.length).toBe(1)
    expect(f.dispatched[0]?.data).toMatchObject({
      costCenterId: "COST_CENTER-1",
      availabilityAccountId: "AVAILABILITY_ACCOUNT-1",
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
    const f = fixture({ allowed: false })
    await f.send({ text: getTelegramMainMenuOptions("es").options[0]!.text })
    expect(f.session).toBeUndefined()
    expect(f.dispatched).toHaveLength(0)
  })

  it("recognizes a menu rendered in a different language", async () => {
    const f = fixture()
    await f.send({ text: getTelegramMainMenuOptions("pt-BR").options[1]!.text })
    expect(f.session?.action).toBe("INCOME")
  })

  it("starts income with concept selection", async () => {
    const f = fixture()
    await f.send({ text: getTelegramMainMenuOptions("es").options[1]!.text })
    expect(currentStep(f.session!)).toBe("FINANCIAL_CONCEPT")
    await f.click("0")
    expect(currentStep(f.session!)).toBe("AVAILABILITY_ACCOUNT")
  })

  it("walks concept, cost center and account for an expense", async () => {
    const f = fixture()
    await f.send({ text: getTelegramMainMenuOptions("es").options[2]!.text })
    expect(currentStep(f.session!)).toBe("FINANCIAL_CONCEPT")
    await f.click("0")
    expect(currentStep(f.session!)).toBe("COST_CENTER")
    await f.click("0")
    expect(currentStep(f.session!)).toBe("AVAILABILITY_ACCOUNT")
    await f.click("0")
    expect(currentStep(f.session!)).toBe("ATTACHMENTS")
    expect(f.session?.data.financialConceptId).toBe("FINANCIAL_CONCEPT-1")
  })

  it("uses the linked user language instead of the Telegram client language", async () => {
    const f = fixture({ lang: "pt-BR", country: "AR" })
    await f.send({ text: getTelegramMainMenuOptions("es").options[0]!.text })
    expect(f.session?.lang).toBe("pt-BR")
    expect(f.session?.country).toBe("AR")
    expect(f.prompts.at(-1)).toContain("centro de custo")
    expect(f.languageLookups).toBe(1)

    await f.click("0")
    expect(f.session?.lang).toBe("pt-BR")
    expect(f.session?.country).toBe("AR")
    expect(f.languageLookups).toBe(2)
  })

  it("falls back to the Telegram language when the user language cannot be resolved", async () => {
    const f = fixture({ lang: undefined })
    await f.send({ text: getTelegramMainMenuOptions("es").options[0]!.text })
    expect(f.session?.lang).toBe("es")
    expect(f.session?.country).toBe("pt-BR")
  })

  it("refreshes an open session when the user changes language", async () => {
    const f = fixture({ lang: "pt-BR" })
    await f.send({ text: getTelegramMainMenuOptions("es").options[0]!.text })
    expect(f.session?.lang).toBe("pt-BR")

    f.setLang("es")
    await f.click("0")
    expect(f.session?.lang).toBe("es")
    expect(f.prompts.at(-1)).toContain("cuenta de disponibilidad")
  })

  it("refreshes the open session when the church country changes", async () => {
    const f = fixture({ lang: "pt-BR", country: "BR" })
    await f.send({ text: getTelegramMainMenuOptions("es").options[0]!.text })
    expect(f.session?.country).toBe("BR")

    f.setCountry("AR")
    await f.click("0")
    expect(f.session?.country).toBe("AR")
    expect(f.session?.lang).toBe("pt-BR")
  })

  it("/start resets the open operation and shows the main menu", async () => {
    const f = fixture({ lang: "pt-BR" })
    await f.send({ text: getTelegramMainMenuOptions("es").options[0]!.text })
    await f.click("0")
    expect(f.session).toBeDefined()

    await f.send({ text: "/start" })
    expect(f.session).toBeUndefined()
    expect(f.menu.at(-1)).toBe("Selecione a operação desejada.")
    expect(f.dispatched).toHaveLength(0)
  })

  it("sends the linking instructions to an unlinked Telegram user", async () => {
    const f = fixture({ linked: false })
    await f.send({ text: "Hola" })
    expect(f.messages.at(-1)).toBe(getTelegramReplyCatalog("es").missingToken)
    expect(f.session).toBeUndefined()
    expect(f.dispatched).toHaveLength(0)
  })

  it("tolerates malformed text and photo fields", () => {
    expect(() =>
      toTelegramEvent({
        update_id: 3,
        message: {
          message_id: 3,
          chat: { id: 100, type: "private" },
          from: { id: 100 },
          text: 123 as unknown as string,
          photo: { file_id: "x" } as unknown as never[],
        },
      })
    ).not.toThrow()
  })
})
