import { describe, expect, it } from "bun:test"
import {
  appendAttachment,
  currentStep,
  isActionAvailable,
  isComplete,
  TELEGRAM_FLOWS,
} from "@/package/chatbot/types/TelegramFlow.definition"
import {
  MAX_ATTACHMENT_BYTES,
  MAX_TOTAL_ATTACHMENT_BYTES,
  type TelegramSession,
} from "@/package/chatbot/types/TelegramFlow.type"

const session = (
  overrides: Partial<TelegramSession> = {}
): TelegramSession => ({
  churchId: "church-1",
  userId: "user-1",
  chatId: "100",
  telegramUserId: "100",
  sessionId: "session-1",
  action: "PURCHASE",
  lang: "pt-BR",
  country: "BR",
  stepIndex: 0,
  revision: 0,
  page: 0,
  options: [],
  ready: false,
  data: { attachments: [] },
  ...overrides,
})

const attachment = (messageId: number, fileSize?: number) => ({
  fileId: "file-" + messageId,
  mimeType: "image/jpeg",
  fileSize,
  messageId,
})

describe("Telegram flow definition", () => {
  it("offers purchase only and keeps the other definitions for later", () => {
    expect(isActionAvailable("PURCHASE")).toBe(true)
    expect(isActionAvailable("INCOME")).toBe(false)
    expect(isActionAvailable("EXPENSE")).toBe(false)
    expect(TELEGRAM_FLOWS.INCOME).toBeDefined()
    expect(TELEGRAM_FLOWS.EXPENSE).toBeDefined()
  })

  it("asks for a description and no financial concept in every flow", () => {
    for (const action of ["PURCHASE", "INCOME", "EXPENSE"] as const) {
      const steps = TELEGRAM_FLOWS[action].map((step) => step.key)
      expect(steps).toContain("DESCRIPTION")
      expect(steps).not.toContain("FINANCIAL_CONCEPT")
      expect(steps.at(-1)).toBe("ATTACHMENTS")
    }
  })

  it("defines the income and expense steps", () => {
    expect(TELEGRAM_FLOWS.INCOME.map((step) => step.key)).toEqual([
      "AVAILABILITY_ACCOUNT",
      "DESCRIPTION",
      "ATTACHMENTS",
    ])
    expect(TELEGRAM_FLOWS.EXPENSE.map((step) => step.key)).toEqual([
      "COST_CENTER",
      "AVAILABILITY_ACCOUNT",
      "DESCRIPTION",
      "ATTACHMENTS",
    ])
  })

  it("requires the description for the income and expense flows", () => {
    const incomeBase = {
      availabilityAccountId: "account-1",
      attachments: [attachment(1)],
    }
    expect(
      isComplete(session({ action: "INCOME", data: { ...incomeBase } }))
    ).toBe(false)
    expect(
      isComplete(
        session({
          action: "INCOME",
          data: { ...incomeBase, description: "Ofrenda del domingo" },
        })
      )
    ).toBe(true)

    const expenseBase = {
      costCenterId: "cost-1",
      availabilityAccountId: "account-1",
      attachments: [attachment(1)],
    }
    expect(
      isComplete(session({ action: "EXPENSE", data: { ...expenseBase } }))
    ).toBe(false)
    expect(
      isComplete(
        session({
          action: "EXPENSE",
          data: { ...expenseBase, description: "Servicio de internet" },
        })
      )
    ).toBe(true)
  })

  it("requires cost center, account, description and at least one attachment", () => {
    expect(isComplete(session())).toBe(false)

    const withCatalogs = session({
      data: {
        costCenterId: "cost-1",
        availabilityAccountId: "account-1",
        attachments: [],
      },
    })
    expect(isComplete(withCatalogs)).toBe(false)

    const withDescription = session({
      data: {
        costCenterId: "cost-1",
        availabilityAccountId: "account-1",
        description: "Compra de toner",
        attachments: [],
      },
    })
    expect(isComplete(withDescription)).toBe(false)

    const complete = session({
      data: {
        costCenterId: "cost-1",
        availabilityAccountId: "account-1",
        description: "Compra de toner",
        attachments: [attachment(1)],
      },
    })
    expect(isComplete(complete)).toBe(true)
  })

  it("rejects a description outside the allowed length", () => {
    const base = {
      costCenterId: "cost-1",
      availabilityAccountId: "account-1",
      attachments: [attachment(1)],
    }
    expect(isComplete(session({ data: { ...base, description: "ab" } }))).toBe(
      false
    )
    expect(
      isComplete(session({ data: { ...base, description: "x".repeat(161) } }))
    ).toBe(false)
    expect(isComplete(session({ data: { ...base, description: "abc" } }))).toBe(
      true
    )
  })

  it("reads an in-flight legacy purchase session as the description step", () => {
    const legacy = session({
      stepIndex: 2,
      data: {
        costCenterId: "cost-1",
        availabilityAccountId: "account-1",
        attachments: [attachment(1)],
      },
    })
    expect(currentStep(legacy)).toBe("DESCRIPTION")
  })

  it("accepts only JPEG and PNG attachments", () => {
    const pdf = session({ attachmentAfterMessageId: 0 })
    expect(
      appendAttachment(pdf, {
        fileId: "pdf",
        mimeType: "application/pdf",
        messageId: 1,
      })
    ).toBe(false)
    expect(pdf.data.attachments).toHaveLength(0)

    expect(appendAttachment(pdf, attachment(1))).toBe(true)
    expect(pdf.data.attachments).toHaveLength(1)
  })

  it("enforces the per-file size, count and accumulated size", () => {
    const oversized = session({ attachmentAfterMessageId: 0 })
    expect(
      appendAttachment(oversized, attachment(1, MAX_ATTACHMENT_BYTES + 1))
    ).toBe(false)

    const accumulated = session({ attachmentAfterMessageId: 0 })
    const quarter = MAX_TOTAL_ATTACHMENT_BYTES / 4
    for (let index = 1; index <= 4; index++) {
      expect(appendAttachment(accumulated, attachment(index, quarter))).toBe(
        true
      )
    }
    expect(appendAttachment(accumulated, attachment(5, quarter))).toBe(false)
    expect(accumulated.data.attachments).toHaveLength(4)

    const full = session({ attachmentAfterMessageId: 0 })
    for (let index = 1; index <= 11; index++) {
      appendAttachment(full, attachment(index))
    }
    expect(full.data.attachments).toHaveLength(10)
  })

  it("allows exactly one attachment for EXPENSE", () => {
    const expense = session({
      action: "EXPENSE",
      attachmentAfterMessageId: 0,
      data: {
        costCenterId: "cost-1",
        availabilityAccountId: "account-1",
        description: "Servicio de internet",
        attachments: [],
      },
    })

    expect(appendAttachment(expense, attachment(1))).toBe(true)
    expect(appendAttachment(expense, attachment(2))).toBe(false)
    expect(expense.data.attachments).toHaveLength(1)
    expect(isComplete(expense)).toBe(true)
  })

  it("ignores attachments sent before the current step", () => {
    const sessionAtAttachments = session({ attachmentAfterMessageId: 10 })
    expect(appendAttachment(sessionAtAttachments, attachment(10))).toBe(false)
    expect(appendAttachment(sessionAtAttachments, attachment(11))).toBe(true)
  })
})
