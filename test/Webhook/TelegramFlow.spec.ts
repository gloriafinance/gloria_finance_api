import { describe, it, expect, jest } from "bun:test"
import {
  TelegramFlowService,
  type TelegramFlowBot,
} from "@/package/chatbot/services/TelegramFlow.service"
import type {
  TelegramSessionStore,
} from "@/package/chatbot/services/TelegramSession.service"
import {
  callbackData,
  currentStep,
} from "@/package/chatbot/types/TelegramFlow.definition"
import {
  MAX_ATTACHMENT_BYTES,
  MAX_TOTAL_ATTACHMENT_BYTES,
  type TelegramAction,
  type TelegramActor,
  type TelegramEvent,
  type TelegramSession,
} from "@/package/chatbot/types/TelegramFlow.type"
import { toTelegramEvent } from "@/package/chatbot/types/TelegramUpdate.type"
import {
  getTelegramMainMenuOptions,
  getTelegramReplyCatalog,
} from "@/package/chatbot/localization/TelegramLinkReply.localization"
import * as TelegramLinkReplyLocalization from "@/package/chatbot/localization/TelegramLinkReply.localization"
import { telegramFlowText } from "@/package/chatbot/localization/TelegramFlow.localization"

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
    initialSession?: TelegramSession
    actionAvailable?: (action: TelegramAction) => boolean
  } = {}
) {
  const allowed = options.allowed ?? true
  const linked = options.linked ?? true
  let resolvedLang = Object.hasOwn(options, "lang") ? options.lang : "pt-BR"
  let resolvedCountry = options.country ?? "BR"
  let session: TelegramSession | undefined = options.initialSession
    ? structuredClone(options.initialSession)
    : undefined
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
  const catalogs = {
    list: async (churchId: string, _action: TelegramAction, step: string) => {
      expect(churchId).toBe(actor.churchId)
      return [{ id: step + "-1", label: step }]
    },
  }
  const service = options.actionAvailable
    ? new TelegramFlowService(
        store,
        {
          resolve: async () => (linked ? actor : undefined),
          can: async () => allowed,
        },
        language,
        catalogs,
        bot,
        async (value) => {
          dispatched.push(structuredClone(value))
        },
        async () => {},
        async () => {},
        options.actionAvailable
      )
    : new TelegramFlowService(
        store,
        {
          resolve: async () => (linked ? actor : undefined),
          can: async () => allowed,
        },
        language,
        catalogs,
        bot,
        async (value) => {
          dispatched.push(structuredClone(value))
        },
        async () => {}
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

const purchaseLabel = () => getTelegramMainMenuOptions("es").options[0]!.text

async function selectCostCenterAndAccount(
  f: ReturnType<typeof fixture>
): Promise<void> {
  await f.send({ text: purchaseLabel() })
  await f.click("0")
  await f.click("0")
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

  it("collects purchase cost center, account, description and files before dispatch", async () => {
    const f = fixture()
    await f.send({ text: purchaseLabel() })
    expect(currentStep(f.session!)).toBe("COST_CENTER")
    const stale = callbackData(f.session!, "0")
    await f.click("0")
    expect(currentStep(f.session!)).toBe("AVAILABILITY_ACCOUNT")
    await f.send({ callback: { id: "old", data: stale } })
    expect(currentStep(f.session!)).toBe("AVAILABILITY_ACCOUNT")
    await f.click("0")
    expect(currentStep(f.session!)).toBe("DESCRIPTION")

    await f.send({ text: "Compra de toner" })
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
      attachment: { fileId: "two", mimeType: "image/png", messageId: 21 },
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
      description: "Compra de toner",
    })
    await f.send({ callback: { id: "repeat", data: finish } })
    expect(f.dispatched.length).toBe(1)
  })

  it("keeps the description step until a valid purpose is provided", async () => {
    const f = fixture()
    await selectCostCenterAndAccount(f)
    expect(currentStep(f.session!)).toBe("DESCRIPTION")

    await f.send({ text: "  " })
    expect(currentStep(f.session!)).toBe("DESCRIPTION")
    await f.send({ text: "ab" })
    expect(currentStep(f.session!)).toBe("DESCRIPTION")
    await f.send({ text: "x".repeat(161) })
    expect(currentStep(f.session!)).toBe("DESCRIPTION")
    expect(f.messages.at(-1)).toBe(telegramFlowText("pt-BR").descriptionInvalid)

    await f.send({ text: "Compra de toner" })
    expect(currentStep(f.session!)).toBe("ATTACHMENTS")
  })

  it("explains the purchase description with concrete examples", async () => {
    const f = fixture({ lang: "es" })
    await selectCostCenterAndAccount(f)

    const prompt = f.prompts.at(-1)!
    expect(prompt).toContain("¿Para qué fue la compra?")
    expect(prompt).toContain("Ejemplos")
    expect(prompt).toContain("culto especial")
    expect(prompt).toContain("una venta")
  })

  it("does not accept commands or menu labels as the purchase description", async () => {
    const f = fixture()
    await selectCostCenterAndAccount(f)

    await f.send({ text: "/foo" })
    expect(currentStep(f.session!)).toBe("DESCRIPTION")
    await f.send({ text: purchaseLabel() })
    expect(currentStep(f.session!)).toBe("DESCRIPTION")
    expect(f.session?.data.description).toBeUndefined()
  })

  it("ignores numeric callbacks while the description is pending", async () => {
    const f = fixture()
    await selectCostCenterAndAccount(f)

    await f.click("0")
    expect(currentStep(f.session!)).toBe("DESCRIPTION")
  })

  it("ignores photos sent before the description", async () => {
    const f = fixture()
    await selectCostCenterAndAccount(f)

    await f.send({
      messageId: 50,
      attachment: { fileId: "early", mimeType: "image/jpeg", messageId: 50 },
    })
    expect(f.session?.data.attachments).toHaveLength(0)
    expect(currentStep(f.session!)).toBe("DESCRIPTION")
  })

  it("rejects unsupported attachments and enforces the file limits", async () => {
    const f = fixture()
    await selectCostCenterAndAccount(f)
    await f.send({ text: "Compra de toner" })

    await f.send({
      messageId: 60,
      attachment: { fileId: "pdf", mimeType: "application/pdf", messageId: 60 },
    })
    expect(f.session?.data.attachments).toHaveLength(0)
    expect(f.messages.at(-1)).toBe(telegramFlowText("pt-BR").invalid)

    await f.send({
      messageId: 61,
      attachment: {
        fileId: "big",
        mimeType: "image/jpeg",
        fileSize: MAX_ATTACHMENT_BYTES + 1,
        messageId: 61,
      },
    })
    expect(f.session?.data.attachments).toHaveLength(0)

    for (let index = 0; index < 11; index++) {
      const messageId = 100 + index
      await f.send({
        messageId,
        attachment: {
          fileId: "file-" + index,
          mimeType: "image/jpeg",
          messageId,
        },
      })
    }
    expect(f.session?.data.attachments).toHaveLength(10)
    expect(f.messages.at(-1)).toBe(telegramFlowText("pt-BR").invalid)
  })

  it("enforces the accumulated attachment size", async () => {
    const f = fixture()
    await selectCostCenterAndAccount(f)
    await f.send({ text: "Compra de toner" })

    for (let index = 0; index < 5; index++) {
      const messageId = 200 + index
      await f.send({
        messageId,
        attachment: {
          fileId: "file-" + index,
          mimeType: "image/jpeg",
          fileSize: MAX_TOTAL_ATTACHMENT_BYTES / 4,
          messageId,
        },
      })
    }
    expect(f.session?.data.attachments).toHaveLength(4)
    expect(f.messages.at(-1)).toBe(telegramFlowText("pt-BR").invalid)
  })

  it("supports cancellation without dispatching", async () => {
    const f = fixture()
    await f.send({ text: purchaseLabel() })
    await f.click("cancel")
    expect(f.session).toBeUndefined()
    expect(f.dispatched).toHaveLength(0)
  })

  it("does not start an operation without the required permissions", async () => {
    const f = fixture({ allowed: false })
    await f.send({ text: purchaseLabel() })
    expect(f.session).toBeUndefined()
    expect(f.dispatched).toHaveLength(0)
  })

  it("keeps EXPENSE disabled by default and enforces one image only when tests enable it", async () => {
    const initialSession: TelegramSession = {
      ...actor,
      sessionId: "expense-session-1",
      action: "EXPENSE",
      lang: "es",
      country: "BR",
      stepIndex: 3,
      revision: 4,
      page: 0,
      options: [],
      data: {
        costCenterId: "COST_CENTER-1",
        availabilityAccountId: "AVAILABILITY_ACCOUNT-1",
        description: "Compra de combustible",
        attachments: [],
      },
      ready: false,
    }
    const disabled = fixture({
      lang: "es",
      initialSession: { ...initialSession, sessionId: "expense-disabled" },
    })
    await disabled.send({ text: "hola" })
    expect(disabled.session).toBeUndefined()
    expect(disabled.menu.at(-1)).toBe(telegramFlowText("es").notAvailable)

    const enabled = fixture({
      lang: "es",
      initialSession,
      actionAvailable: (action) => action !== "INCOME",
    })
    await enabled.send({
      messageId: 30,
      attachment: {
        fileId: "expense-1",
        mimeType: "image/jpeg",
        messageId: 30,
      },
    })
    expect(enabled.session?.data.attachments).toHaveLength(1)

    await enabled.send({
      messageId: 31,
      attachment: {
        fileId: "expense-2",
        mimeType: "image/jpeg",
        messageId: 31,
      },
    })
    expect(enabled.session?.data.attachments).toHaveLength(1)
    expect(enabled.messages.at(-1)).toBe(telegramFlowText("es").invalid)

    await enabled.click("finish")
    expect(enabled.dispatched).toHaveLength(1)
    expect(enabled.dispatched[0]).toEqual(
      expect.objectContaining({
        action: "EXPENSE",
        ready: true,
        data: expect.objectContaining({
          attachments: [expect.objectContaining({ fileId: "expense-1" })],
        }),
      })
    )
  })

  it("offers only purchase and help and ignores retired menu labels", async () => {
    const options = getTelegramMainMenuOptions("es").options
    expect(options.map((option) => option.action)).toEqual(["PURCHASE", "HELP"])

    const f = fixture()
    await f.send({ text: "💰Registrar ingreso" })
    expect(f.session).toBeUndefined()
    expect(f.menu.at(-1)).toBe(telegramFlowText("pt-BR").welcome)
  })

  it("rejects a purchase when the church country is not supported", async () => {
    const f = fixture({ lang: "es", country: "US" })
    await f.send({ text: purchaseLabel() })
    expect(f.session).toBeUndefined()
    expect(f.menu.at(-1)).toBe(telegramFlowText("es").unsupportedRegion)
  })

  it("rejects EXPENSE when started in an unsupported region", async () => {
    const resolveAction = jest
      .spyOn(TelegramLinkReplyLocalization, "resolveTelegramMenuAction")
      .mockReturnValue("EXPENSE")
    const f = fixture({
      lang: "es",
      country: "US",
      actionAvailable: (action) => action !== "INCOME",
    })

    try {
      await f.send({ text: "EXPENSE" })
    } finally {
      resolveAction.mockRestore()
    }

    expect(f.session).toBeUndefined()
    expect(f.menu.at(-1)).toBe(telegramFlowText("es").unsupportedRegion)
  })

  it("uses the linked user language instead of the Telegram client language", async () => {
    const f = fixture({ lang: "pt-BR", country: "VE" })
    await f.send({ text: purchaseLabel() })
    expect(f.session?.lang).toBe("pt-BR")
    expect(f.session?.country).toBe("VE")
    expect(f.prompts.at(-1)).toContain("centro de custo")
    expect(f.languageLookups).toBe(1)

    await f.click("0")
    expect(f.session?.lang).toBe("pt-BR")
    expect(f.session?.country).toBe("VE")
    expect(f.languageLookups).toBe(2)
  })

  it("falls back to the Telegram language when the user language cannot be resolved", async () => {
    const f = fixture({ lang: undefined })
    await f.send({ text: purchaseLabel() })
    expect(f.session?.lang).toBe("es")
    expect(f.session?.country).toBe("BR")
  })

  it("refreshes an open session when the user changes language", async () => {
    const f = fixture({ lang: "pt-BR" })
    await f.send({ text: purchaseLabel() })
    expect(f.session?.lang).toBe("pt-BR")

    f.setLang("es")
    await f.click("0")
    expect(f.session?.lang).toBe("es")
    expect(f.prompts.at(-1)).toContain("cuenta de disponibilidad")
  })

  it("refreshes the open session when the church country changes", async () => {
    const f = fixture({ lang: "pt-BR", country: "BR" })
    await f.send({ text: purchaseLabel() })
    expect(f.session?.country).toBe("BR")

    f.setCountry("AR")
    await f.click("0")
    expect(f.session?.country).toBe("AR")
    expect(f.session?.lang).toBe("pt-BR")
  })

  it("/start resets the open operation and shows the main menu", async () => {
    const f = fixture({ lang: "pt-BR" })
    await f.send({ text: purchaseLabel() })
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
