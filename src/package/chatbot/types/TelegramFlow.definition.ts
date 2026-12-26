import { maxAssistanceImages } from "../services/AssistanceContract"
import { isIncomeDate, parseIncomeAmount } from "./TelegramIncomeValues"
import {
  ATTACHMENT_MIME_TYPES,
  DESCRIPTION_MAX_LENGTH,
  DESCRIPTION_MIN_LENGTH,
  MAX_ATTACHMENT_BYTES,
  MAX_TOTAL_ATTACHMENT_BYTES,
  TELEGRAM_AVAILABLE_ACTIONS,
  type CatalogStep,
  type TelegramAction,
  type TelegramAttachment,
  type TelegramSession,
  type TelegramStep,
} from "./TelegramFlow.type"

type CatalogField =
  "costCenterId" | "availabilityAccountId" | "financialConceptId"

export type CatalogStepDefinition = {
  key: CatalogStep
  kind: "catalog"
  field: CatalogField
}

export type TextStepDefinition = {
  key: "DESCRIPTION"
  kind: "text"
  field: "description"
  minLength: number
  maxLength: number
}

export type AttachmentsStepDefinition = {
  key: "ATTACHMENTS"
  kind: "attachments"
}

export type TelegramStepDefinition =
  | CatalogStepDefinition
  | TextStepDefinition
  | AttachmentsStepDefinition
  | { key: "INCOME_AMOUNT"; kind: "incomeAmount" }
  | { key: "INCOME_DATE_CHOICE"; kind: "incomeDateChoice" }
  | { key: "INCOME_DATE"; kind: "incomeDate" }

const catalog = (
  key: CatalogStep,
  field: CatalogField
): CatalogStepDefinition => ({ key, kind: "catalog", field })

const description = (): TextStepDefinition => ({
  key: "DESCRIPTION",
  kind: "text",
  field: "description",
  minLength: DESCRIPTION_MIN_LENGTH,
  maxLength: DESCRIPTION_MAX_LENGTH,
})

const attachments = (): AttachmentsStepDefinition => ({
  key: "ATTACHMENTS",
  kind: "attachments",
})

export const TELEGRAM_FLOWS: Record<
  TelegramAction,
  readonly TelegramStepDefinition[]
> = {
  PURCHASE: [
    catalog("COST_CENTER", "costCenterId"),
    catalog("AVAILABILITY_ACCOUNT", "availabilityAccountId"),
    description(),
    attachments(),
  ],
  INCOME: [catalog("AVAILABILITY_ACCOUNT", "availabilityAccountId")],
  EXPENSE: [
    catalog("COST_CENTER", "costCenterId"),
    catalog("AVAILABILITY_ACCOUNT", "availabilityAccountId"),
    description(),
    attachments(),
  ],
}

const INCOME_FLOWS: Record<"CASH" | "BANK", readonly TelegramStepDefinition[]> =
  {
    CASH: [
      ...TELEGRAM_FLOWS.INCOME,
      { key: "INCOME_AMOUNT", kind: "incomeAmount" },
      { key: "INCOME_DATE_CHOICE", kind: "incomeDateChoice" },
      { key: "INCOME_DATE", kind: "incomeDate" },
      description(),
    ],
    BANK: [...TELEGRAM_FLOWS.INCOME, attachments(), description()],
  }

function flowSteps(
  session: TelegramSession
): readonly TelegramStepDefinition[] {
  if (session.action === "INCOME") {
    const mode = session.data.incomeMode
    if (mode === "CASH" || mode === "BANK") return INCOME_FLOWS[mode]
  }
  return TELEGRAM_FLOWS[session.action]
}

export function isActionAvailable(action: TelegramAction): boolean {
  return TELEGRAM_AVAILABLE_ACTIONS.includes(action)
}

export function currentStepDefinition(
  session: TelegramSession
): TelegramStepDefinition {
  const step = flowSteps(session)[session.stepIndex]
  if (!step) throw new Error("Invalid Telegram conversation step")
  return step
}

export function currentStep(session: TelegramSession): TelegramStep {
  return currentStepDefinition(session).key
}

export function writeStepValue(
  session: TelegramSession,
  step: CatalogStepDefinition | TextStepDefinition,
  value: string
): void {
  session.data[step.field] = value
}

function isStepFilled(
  session: TelegramSession,
  step: TelegramStepDefinition
): boolean {
  if (step.kind === "attachments") {
    return session.data.attachments.length > 0
  }
  if (step.kind === "catalog") {
    return Boolean(session.data[step.field])
  }
  if (step.kind === "incomeAmount") {
    const amount = session.data.receivedAmount
    return amount !== undefined && parseIncomeAmount(amount, "en") === amount
  }
  if (step.kind === "incomeDateChoice") return true
  if (step.kind === "incomeDate") {
    return isIncomeDate(session.data.receivedDate ?? "")
  }
  const description = session.data[step.field]?.trim()
  return Boolean(
    description &&
    description.length >= step.minLength &&
    description.length <= step.maxLength
  )
}

export function isComplete(session: TelegramSession): boolean {
  const steps = flowSteps(session)
  if (session.action === "INCOME") {
    const { incomeMode, attachments, receivedAmount, receivedDate } =
      session.data
    if (incomeMode === "CASH") {
      if (attachments.length !== 0) return false
    } else if (incomeMode === "BANK") {
      const [receipt] = attachments
      if (
        attachments.length !== 1 ||
        !receipt ||
        !isAllowedAttachment(receipt) ||
        !isIncomeReceiptReference(receipt) ||
        receivedAmount !== undefined ||
        receivedDate !== undefined
      )
        return false
    } else {
      return false
    }
  }
  return steps.every((step) => isStepFilled(session, step))
}

function isAllowedAttachment(attachment: TelegramAttachment): boolean {
  return (
    ATTACHMENT_MIME_TYPES.includes(attachment.mimeType) &&
    (attachment.fileSize ?? 0) <= MAX_ATTACHMENT_BYTES
  )
}

function isIncomeReceiptReference(attachment: TelegramAttachment): boolean {
  return (
    Boolean(attachment.fileId.trim()) &&
    Number.isSafeInteger(attachment.messageId) &&
    attachment.messageId > 0 &&
    (attachment.fileSize === undefined ||
      (Number.isSafeInteger(attachment.fileSize) && attachment.fileSize > 0))
  )
}

export function canAppendAttachment(
  session: TelegramSession,
  attachment: TelegramAttachment
): boolean {
  const totalBytes = session.data.attachments.reduce(
    (total, file) => total + (file.fileSize ?? 0),
    0
  )
  return (
    isAllowedAttachment(attachment) &&
    session.data.attachments.length < maxAssistanceImages(session.action) &&
    (session.action !== "INCOME" ||
      (session.data.incomeMode === "BANK" &&
        isIncomeReceiptReference(attachment))) &&
    totalBytes + (attachment.fileSize ?? 0) <= MAX_TOTAL_ATTACHMENT_BYTES &&
    attachment.messageId > (session.attachmentAfterMessageId ?? 0) &&
    !session.data.attachments.some(
      (file) => file.messageId === attachment.messageId
    )
  )
}

export const callbackData = (session: TelegramSession, value: string) =>
  ["f", session.sessionId, session.revision, value].join(":")

export function parseCallback(
  session: TelegramSession,
  value?: string
): string | undefined {
  if (!value) return undefined
  const parts = value.split(":")
  if (
    parts.length !== 4 ||
    parts[0] !== "f" ||
    parts[1] !== session.sessionId ||
    parts[2] !== String(session.revision)
  ) {
    return undefined
  }
  return parts[3]
}
