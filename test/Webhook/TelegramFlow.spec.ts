import {
  afterEach,
  beforeEach,
  describe,
  it,
  expect,
  setSystemTime,
} from "bun:test"
import {
  AccountType,
  AvailabilityAccount,
  type IAvailabilityAccountRepository,
} from "@/FinanceConfig/domain"
import {
  FinancialTools,
  type TelegramFinancialCatalogs,
} from "@/package/chatbot/services/chatbot/FinancialTools"
import { dispatchTelegramAssistance } from "@/package/chatbot/services/TelegramFlow.factory"
import type { InlineKeyboard } from "@/package/chatbot/services/ChatBot.service"
import {
  TelegramFlowService,
  type TelegramFlowBot,
} from "@/package/chatbot/services/TelegramFlow.service"
import type { TelegramSessionStore } from "@/package/chatbot/services/TelegramSession.service"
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
  resolveTelegramMenuAction,
} from "@/package/chatbot/localization/TelegramLinkReply.localization"
import { telegramFlowText } from "@/package/chatbot/localization/TelegramFlow.localization"

import {
  PNG_RECEIPT_BASE64,
  JPEG_RECEIPT_BASE64,
  PNG_WITH_ANIMATION_CONTROL_BASE64,
} from "../fixtures/telegram-receipts"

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
    catalogs?: TelegramFinancialCatalogs
    timezone?: string
    onDispatch?: (session: TelegramSession) => Promise<void>
  } = {}
) {
  let allowed = options.allowed ?? true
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
  const keyboards: InlineKeyboard[] = []
  const downloaded: string[] = []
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
    async sendOptions(_chatId, text, keyboard) {
      prompts.push(text)
      keyboards.push(keyboard)
    },
    async answerCallbackQuery() {},
    async downloadFile(file) {
      downloaded.push(file.fileId)
      const dataById: Record<string, string> = {
        corrupt: Buffer.from("not a PNG").toString("base64"),
        animated: PNG_WITH_ANIMATION_CONTROL_BASE64,
      }
      return {
        mimeType: file.mimeType,
        data:
          dataById[file.fileId] ??
          (file.mimeType === "image/jpeg"
            ? JPEG_RECEIPT_BASE64
            : PNG_RECEIPT_BASE64),
      }
    },
  }
  const language = {
    resolve: async (subject: { churchId: string; memberId?: string }) => {
      expect(subject).toEqual({
        churchId: actor.churchId,
        memberId: actor.memberId,
      })
      languageLookups++
      if (!resolvedLang) return undefined
      return {
        lang: resolvedLang,
        country: resolvedCountry,
        timezone: options.timezone ?? "America/Sao_Paulo",
      }
    },
  }
  const catalogs = options.catalogs ?? {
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
          await options.onDispatch?.(value)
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
          await options.onDispatch?.(value)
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
    setAllowed(value: boolean) {
      allowed = value
    },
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
    keyboards,
    downloaded,
  }
}

const menuLabel = (action: TelegramAction, lang = "es") =>
  getTelegramMainMenuOptions(lang).options.find(
    (option) => option.action === action
  )!.text
const purchaseLabel = () => menuLabel("PURCHASE")
const expenseLabel = (lang = "es") => menuLabel("EXPENSE", lang)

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

  it("starts EXPENSE from the menu and enforces one image only", async () => {
    const f = fixture({ lang: "es", country: "BR" })
    await f.send({ text: expenseLabel() })
    expect(f.session?.action).toBe("EXPENSE")
    await f.click("0")
    await f.click("0")
    await f.send({ text: "Combustible para el ministerio" })

    await f.send({
      messageId: 30,
      attachment: {
        fileId: "expense-1",
        mimeType: "image/jpeg",
        messageId: 30,
      },
    })
    expect(f.session?.data.attachments).toHaveLength(1)

    await f.send({
      messageId: 31,
      attachment: {
        fileId: "expense-2",
        mimeType: "image/jpeg",
        messageId: 31,
      },
    })
    expect(f.session?.data.attachments).toHaveLength(1)
    expect(f.messages.at(-1)).toBe(telegramFlowText("es").invalid)

    await f.click("finish")
    expect(f.dispatched).toHaveLength(1)
    expect(f.dispatched[0]).toEqual(
      expect.objectContaining({
        action: "EXPENSE",
        ready: true,
        data: expect.objectContaining({
          attachments: [expect.objectContaining({ fileId: "expense-1" })],
        }),
      })
    )
  })

  it("offers and recognizes EXPENSE in every supported menu locale", async () => {
    const menus = {
      es: [
        ["INCOME", "💰 Registrar ingreso"],
        ["EXPENSE", "💸 Registrar gasto"],
        ["PURCHASE", "🛒 Registrar una compra"],
        ["HELP", "❓ Ayuda"],
      ],
      "pt-BR": [
        ["INCOME", "💰 Registrar receita"],
        ["EXPENSE", "💸 Registrar despesa"],
        ["PURCHASE", "🛒 Registrar uma compra"],
        ["HELP", "❓ Ajuda"],
      ],
      en: [
        ["INCOME", "💰 Register income"],
        ["EXPENSE", "💸 Register expense"],
        ["PURCHASE", "🛒 Register purchase"],
        ["HELP", "❓ Help"],
      ],
    } as const

    for (const [lang, menu] of Object.entries(menus)) {
      const options = getTelegramMainMenuOptions(lang).options
      expect(options.map(({ action, text }) => [action, text])).toEqual(menu)
      for (const [action, text] of menu) {
        expect(resolveTelegramMenuAction(text, lang)).toBe(action)
      }
    }

    const f = incomeFixture(AccountType.CASH)
    await f.send({ text: "💰 Registrar receita" })
    expect(f.session?.action).toBe("INCOME")
  })

  it("continues to recognize the previous purchase and help labels", () => {
    const previousLabels = [
      ["PURCHASE", "🛒Registrar uma compra"],
      ["PURCHASE", "🛒Registrar una compra"],
      ["PURCHASE", "🛒Register purchase"],
      ["HELP", "❔ Ajuda"],
      ["HELP", "❔ Ayuda"],
      ["HELP", "❔ Help"],
    ] as const

    for (const [action, label] of previousLabels) {
      expect(resolveTelegramMenuAction(label, "es")).toBe(action)
    }
  })

  it("renders operation-specific expense prompts without changing purchase prompts", async () => {
    const expected = [
      {
        lang: "es",
        description:
          "¿Para qué fue el gasto? Describe brevemente su finalidad. Por ejemplo: combustible, mantenimiento o ayuda ministerial.",
        files:
          "Envía una imagen JPEG o PNG del comprobante de pago, de hasta 5 MB. Después, presiona Finalizar.",
      },
      {
        lang: "pt-BR",
        description:
          "Qual foi a finalidade da despesa? Descreva brevemente. Por exemplo: combustível, manutenção ou ajuda ministerial.",
        files:
          "Envie uma imagem JPEG ou PNG do comprovante de pagamento, de até 5 MB. Depois, pressione Finalizar.",
      },
      {
        lang: "en",
        description:
          "What was the expense for? Briefly describe its purpose. For example: fuel, maintenance or ministry assistance.",
        files:
          "Send one JPEG or PNG image of the payment receipt, up to 5 MB. Then press Finish.",
      },
    ] as const

    for (const item of expected) {
      const f = fixture({ lang: item.lang, country: "BR" })
      await f.send({ text: expenseLabel(item.lang) })
      await f.click("0")
      await f.click("0")
      expect(f.prompts.at(-1)).toBe(item.description)

      await f.send({ text: "Gasto de manutenção" })
      expect(f.prompts.at(-1)).toContain(item.files)
    }

    const purchase = fixture({ lang: "es", country: "BR" })
    await purchase.send({ text: purchaseLabel() })
    await purchase.click("0")
    await purchase.click("0")
    expect(purchase.prompts.at(-1)).toContain("¿Para qué fue la compra?")
  })

  it("rejects a purchase when the church country is not supported", async () => {
    const f = fixture({ lang: "es", country: "US" })
    await f.send({ text: purchaseLabel() })
    expect(f.session).toBeUndefined()
    expect(f.menu.at(-1)).toBe(telegramFlowText("es").unsupportedRegion)
  })

  it("rejects EXPENSE when started in an unsupported region", async () => {
    const f = fixture({
      lang: "es",
      country: "US",
    })

    await f.send({ text: expenseLabel() })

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

const incomeLabel = "💰 Registrar receita"

function incomeAccount(type: AccountType) {
  // Give every account a name that suggests a different modality than its type.
  return AvailabilityAccount.create(
    actor.churchId,
    type === AccountType.CASH ? "Banco Central" : "Caixa",
    true,
    type,
    "R$",
    type === AccountType.BANK ? { bankId: "bank-1" } : undefined
  )
}

function incomeFixture(
  type: AccountType,
  options: Parameters<typeof fixture>[0] = {}
) {
  let account = incomeAccount(type)
  const many = async (filter: { churchId: string; active: boolean }) => {
    expect(filter).toEqual({ churchId: actor.churchId, active: true })
    return account.getChurchId() === filter.churchId &&
      account.toPrimitives().active === filter.active
      ? [account]
      : []
  }
  const f = fixture({
    actionAvailable: (action) => action === "INCOME",
    ...options,
    catalogs: new FinancialTools(
      {} as never,
      { many } as unknown as IAvailabilityAccountRepository,
      {} as never,
      {
        all: async () => [
          {
            getBankId: () => "bank-1",
            getChurchId: () => actor.churchId,
            isActive: () => true,
            isConnectedProvider: () => false,
          },
        ],
      } as never
    ),
  })
  return {
    ...f,
    get session() {
      return f.session
    },
    accountId: account.getAvailabilityAccountId(),
    async selectAccount() {
      await f.send({ text: incomeLabel })
      await f.click("0")
    },
    changeAccount(
      changes: Partial<ReturnType<AvailabilityAccount["toPrimitives"]>>
    ) {
      account = AvailabilityAccount.fromPrimitives({
        ...account.toPrimitives(),
        ...changes,
      })
    },
  }
}

const receipt = {
  fileId: "receipt-1",
  mimeType: "image/png",
  messageId: 50,
  fileSize: 100,
}

describe("Telegram INCOME conversation", () => {
  beforeEach(() => setSystemTime(new Date("2026-12-25T01:00:00Z")))
  afterEach(() => setSystemTime())

  it("collects CASH with Today using the church date across UTC midnight", async () => {
    const f = incomeFixture(AccountType.CASH, {
      timezone: "America/Sao_Paulo",
    })
    await f.send({ text: incomeLabel })
    expect(f.prompts.at(-1)).toBe(telegramFlowText("pt-BR").incomeAccount)
    const oldAccount = f.keyboards.at(-1)![0]![0]!.callback_data
    await f.click("0")
    expect(currentStep(f.session!)).toBe("INCOME_AMOUNT")
    await f.send({ messageId: receipt.messageId, attachment: receipt })
    expect(f.messages.at(-1)).toBe(
      telegramFlowText("pt-BR").incomeCashAttachment
    )
    expect(f.session?.data.attachments).toEqual([])
    expect(f.downloaded).toHaveLength(0)
    await f.send({ text: "150,09", updateId: 501 })
    expect(currentStep(f.session!)).toBe("INCOME_DATE_CHOICE")
    const keyboard = f.keyboards.at(-1)!
    expect(keyboard[0]?.map((button) => button.text)).toEqual([
      "Hoje",
      "Outra data",
    ])
    await f.send({ callback: { id: "stale", data: oldAccount } })
    await f.send({ text: "150,09", updateId: 501 })
    expect(currentStep(f.session!)).toBe("INCOME_DATE_CHOICE")
    await f.send({
      callback: { id: "today", data: keyboard[0]![0]!.callback_data },
    })
    expect(currentStep(f.session!)).toBe("DESCRIPTION")
    await f.send({ text: "  Oferta do culto  ", updateId: 510 })
    await f.send({ text: "  Oferta do culto  ", updateId: 510 })
    expect(f.dispatched).toHaveLength(1)
    expect(f.dispatched[0]?.data).toEqual({
      incomeMode: "CASH",
      availabilityAccountId: f.accountId,
      receivedAmount: "150.09",
      receivedDate: "2026-12-24",
      description: "Oferta do culto",
      attachments: [],
    })
    expect(f.session).toBeUndefined()
    expect(f.menu.at(-1)).toBe(telegramFlowText("pt-BR").incomeComplete)
  })

  it("rejects Today without advancing when the church timezone is invalid", async () => {
    const f = incomeFixture(AccountType.CASH, {
      lang: "es",
      timezone: "America/SaoPaulo",
    })
    await f.selectAccount()
    await f.send({ text: "150,50" })

    const today = f.keyboards.at(-1)![0]![0]!.callback_data
    await expect(
      f.send({ callback: { id: "invalid-timezone-today", data: today } })
    ).resolves.toBeUndefined()

    expect(f.session?.stepIndex).toBe(2)
    expect(currentStep(f.session!)).toBe("INCOME_DATE_CHOICE")
    expect(f.session?.data.receivedDate).toBeUndefined()
    expect(f.dispatched).toHaveLength(0)
    expect(f.messages.at(-1)).toBe(telegramFlowText("es").incomeTimezoneInvalid)
  })

  it("rejects a manual date without advancing when the church timezone is invalid", async () => {
    const f = incomeFixture(AccountType.CASH, {
      lang: "en",
      timezone: "America/SaoPaulo",
    })
    await f.selectAccount()
    await f.send({ text: "150.50" })
    await f.click("other-date")

    await expect(f.send({ text: "12/24/2026" })).resolves.toBeUndefined()

    expect(currentStep(f.session!)).toBe("INCOME_DATE")
    expect(f.session?.data.receivedDate).toBeUndefined()
    expect(f.dispatched).toHaveLength(0)
    expect(f.messages.at(-1)).toBe(telegramFlowText("en").incomeTimezoneInvalid)
  })

  it.each([
    ["es", "0050,1", "29/02/2024", "31/02/2024"],
    ["en", "50.10", "02/29/2024", "02/31/2024"],
  ])(
    "collects a strict manual date and amount in %s",
    async (lang, amount, date, invalidDate) => {
      const text = telegramFlowText(lang)
      const f = incomeFixture(AccountType.CASH, { lang })
      await f.selectAccount()
      for (const input of [
        "0",
        "-1",
        "word",
        "1e2",
        "1.234",
        "1,234",
        "1,000.00",
        "90071992547409" + (lang === "en" ? ".92" : ",92"),
      ]) {
        await f.send({ text: input })
        expect(currentStep(f.session!)).toBe("INCOME_AMOUNT")
        expect(f.messages.at(-1)).toBe(text.incomeAmountInvalid)
      }
      await f.send({ text: amount })
      await f.click("other-date")
      expect(f.prompts.at(-1)).toBe(text.incomeDate)
      for (const input of [invalidDate, "2024-02-29", "12/12/9999"]) {
        await f.send({ text: input })
        expect(f.messages.at(-1)).toBe(text.incomeDateInvalid)
        expect(f.session?.data.receivedDate).toBeUndefined()
        expect(currentStep(f.session!)).toBe("INCOME_DATE")
      }
      await f.send({ text: date })
      for (const invalid of ["/foo", incomeLabel, "ab", "x".repeat(161)]) {
        await f.send({ text: invalid })
        expect(currentStep(f.session!)).toBe("DESCRIPTION")
        expect(f.dispatched).toHaveLength(0)
      }
      await f.send({ text: "  Ofrenda del domingo  " })
      expect(f.dispatched[0]?.data).toMatchObject({
        receivedAmount: "50.10",
        receivedDate: "2024-02-29",
        description: "Ofrenda del domingo",
      })
    }
  )

  it.each([AccountType.BANK, AccountType.WALLET])(
    "requires exactly one valid receipt for %s and goes straight to the reason",
    async (type) => {
      const f = incomeFixture(type)
      const validReceipt = {
        ...receipt,
        mimeType: type === AccountType.BANK ? "image/jpeg" : "image/png",
      }
      await f.selectAccount()
      expect(currentStep(f.session!)).toBe("ATTACHMENTS")
      expect(f.prompts.at(-1)).toContain(telegramFlowText("pt-BR").incomeFiles)
      await f.send({ text: "Oferta" })
      await f.click("finish")
      for (const attachment of [
        { ...receipt, mimeType: "application/pdf" },
        { ...receipt, fileSize: MAX_ATTACHMENT_BYTES + 1 },
        { ...receipt, fileId: "" },
        { ...receipt, messageId: 1 },
        { ...receipt, fileId: "corrupt" },
        { ...receipt, fileId: "animated" },
      ]) {
        await f.send({ messageId: attachment.messageId, attachment })
        expect(f.messages.at(-1)).toBe(telegramFlowText("pt-BR").invalid)
        expect(currentStep(f.session!)).toBe("ATTACHMENTS")
      }
      expect(f.dispatched).toHaveLength(0)
      expect(f.session?.data.incomeMode).toBe("BANK")
      const stale = callbackData(f.session!, "finish")
      await f.send({
        messageId: receipt.messageId,
        updateId: 555,
        attachment: validReceipt,
      })
      expect(currentStep(f.session!)).toBe("DESCRIPTION")
      await f.send({
        messageId: receipt.messageId,
        updateId: 555,
        attachment: validReceipt,
      })
      await f.send({ messageId: receipt.messageId, attachment: validReceipt })
      await f.send({
        messageId: 51,
        attachment: { ...receipt, messageId: 51, fileId: "extra" },
      })
      expect(f.messages.at(-1)).toBe(telegramFlowText("pt-BR").invalid)
      expect(f.downloaded).toEqual(["corrupt", "animated", receipt.fileId])
      await f.send({ callback: { id: "stale", data: stale } })
      expect(f.dispatched).toHaveLength(0)
      await f.send({ text: "Oferta do culto" })
      expect(f.dispatched).toHaveLength(1)
      expect(f.dispatched[0]?.data).toEqual({
        incomeMode: "BANK",
        availabilityAccountId: f.accountId,
        description: "Oferta do culto",
        attachments: [validReceipt],
      })
      expect(f.session).toBeUndefined()
    }
  )

  it.each([
    ["inactive", { active: false }],
    ["another church", { churchId: "church-2" }],
    ["investment", { accountType: AccountType.INVESTMENT }],
    ["unknown type", { accountType: "UNKNOWN" as AccountType }],
  ] as const)(
    "rejects a displayed account that is now %s",
    async (_label, changes) => {
      const f = incomeFixture(AccountType.CASH)
      await f.send({ text: incomeLabel })
      expect(f.session?.options).toHaveLength(1)
      f.changeAccount(changes)
      await f.click("0")
      expect(currentStep(f.session!)).toBe("AVAILABILITY_ACCOUNT")
      expect(f.session?.options).toEqual([])
      expect(f.session?.data.incomeMode).toBeUndefined()
      expect(f.messages.at(-1)).toBe(telegramFlowText("pt-BR").rejected)
    }
  )

  it("classifies by the current account type when revalidating the choice", async () => {
    const f = incomeFixture(AccountType.CASH)
    await f.send({ text: incomeLabel })
    f.changeAccount({ accountType: AccountType.WALLET })
    await f.click("0")
    expect(currentStep(f.session!)).toBe("ATTACHMENTS")
    expect(f.session?.data.incomeMode).toBe("BANK")
  })

  it("checks permission at entry and clears a flow after revocation", async () => {
    const f = incomeFixture(AccountType.CASH, { allowed: false })
    await f.send({ text: incomeLabel })
    expect(f.session).toBeUndefined()
    expect(f.menu.at(-1)).toBe(telegramFlowText("pt-BR").forbidden)
    f.setAllowed(true)
    await f.selectAccount()
    f.setAllowed(false)
    await f.send({ text: "30" })
    expect(f.session).toBeUndefined()
    expect(f.menu.at(-1)).toBe(telegramFlowText("pt-BR").forbidden)
    expect(f.dispatched).toHaveLength(0)
  })

  it("does not resume an INCOME session after the church moves outside supported regions", async () => {
    const f = incomeFixture(AccountType.CASH)
    await f.selectAccount()
    f.setCountry("AR")
    await f.send({ text: "30" })
    expect(f.session).toBeUndefined()
    expect(f.menu.at(-1)).toBe(telegramFlowText("pt-BR").unsupportedRegion)
  })

  it("cancels and restarts with fresh callbacks", async () => {
    const f = incomeFixture(AccountType.BANK)
    await f.selectAccount()
    const stale = callbackData(f.session!, "cancel")
    await f.click("cancel")
    expect(f.session).toBeUndefined()
    await f.send({ text: incomeLabel })
    await f.send({ callback: { id: "old-cancel", data: stale } })
    expect(currentStep(f.session!)).toBe("AVAILABILITY_ACCOUNT")
    await f.send({ text: "/start" })
    expect(f.session).toBeUndefined()
    expect(f.dispatched).toHaveLength(0)
  })

  it.each([
    { incomeMode: "CASH" as const, receivedAmount: "150.50" },
    { incomeMode: "BANK" as const },
  ])(
    "blocks finalization of a ready $incomeMode session with missing data",
    async (data) => {
      const f = fixture({
        actionAvailable: () => true,
        initialSession: {
          ...actor,
          sessionId: "incomplete-income",
          action: "INCOME",
          lang: "pt-BR",
          country: "BR",
          stepIndex: data.incomeMode === "BANK" ? 2 : 4,
          revision: 10,
          page: 0,
          options: [],
          ready: true,
          data: {
            ...data,
            availabilityAccountId: "account-1",
            description: "Oferta do culto",
            attachments: [],
          },
        },
      })
      await expect(f.send({ text: "Oferta do culto" })).rejects.toThrow(
        "Telegram session is incomplete"
      )
      expect(f.dispatched).toHaveLength(0)
    }
  )

  it("retries a complete session after dispatch fails without accepting stale buttons", async () => {
    let attempts = 0
    const f = incomeFixture(AccountType.BANK, {
      onDispatch: async () => {
        if (++attempts === 1) throw new Error("dispatch unavailable")
      },
    })
    await f.send({ text: incomeLabel })
    const stale = callbackData(f.session!, "cancel")
    await f.click("0")
    await f.send({ messageId: receipt.messageId, attachment: receipt })
    const reason = { text: "Oferta do culto", updateId: 700 }
    await expect(f.send(reason)).rejects.toThrow("dispatch unavailable")
    expect(f.session?.ready).toBe(true)

    await f.send({ callback: { id: "stale-cancel", data: stale } })
    expect(f.session?.ready).toBe(true)
    expect(attempts).toBe(1)
    await f.send(reason)
    await f.send(reason)
    expect(attempts).toBe(2)
    expect(f.dispatched).toHaveLength(1)
    expect(f.session).toBeUndefined()
  })

  it("rejects INCOME when the action is explicitly unavailable", async () => {
    const f = fixture({ actionAvailable: () => false })
    await f.send({ text: incomeLabel })
    expect(f.session).toBeUndefined()
    expect(f.menu.at(-1)).toBe(telegramFlowText("pt-BR").notAvailable)
  })
})
