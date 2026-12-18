import {
  ATTACHMENT_MIME_TYPES,
  DESCRIPTION_MAX_LENGTH,
  DESCRIPTION_MIN_LENGTH,
  MAX_EXPENSE_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
  MAX_PURCHASE_ATTACHMENTS,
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
  CatalogStepDefinition | TextStepDefinition | AttachmentsStepDefinition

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

/**
 * The conversation step order has a single owner: this table. Every action asks
 * for a short purpose description before the receipts; income and expense no
 * longer ask the user to pick a financial concept. Incomes and expenses keep
 * their definitions so they can be re-enabled without rewriting the engine,
 * but only available actions can be started or queued.
 */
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
  INCOME: [
    catalog("AVAILABILITY_ACCOUNT", "availabilityAccountId"),
    description(),
    attachments(),
  ],
  EXPENSE: [
    catalog("COST_CENTER", "costCenterId"),
    catalog("AVAILABILITY_ACCOUNT", "availabilityAccountId"),
    description(),
    attachments(),
  ],
}

export function isActionAvailable(action: TelegramAction): boolean {
  return TELEGRAM_AVAILABLE_ACTIONS.includes(action)
}

export function currentStepDefinition(
  session: TelegramSession
): TelegramStepDefinition {
  const step = TELEGRAM_FLOWS[session.action]?.[session.stepIndex]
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
  const description = session.data[step.field]?.trim()
  return Boolean(
    description &&
    description.length >= step.minLength &&
    description.length <= step.maxLength
  )
}

export function isComplete(session: TelegramSession): boolean {
  const steps = TELEGRAM_FLOWS[session.action]
  if (!steps) return false
  if (session.data.attachments.length === 0) {
    return false
  }
  return steps.every((step) => isStepFilled(session, step))
}

export function appendAttachment(
  session: TelegramSession,
  attachment: TelegramAttachment
): boolean {
  const totalBytes = session.data.attachments.reduce(
    (total, file) => total + (file.fileSize ?? 0),
    0
  )
  if (
    !ATTACHMENT_MIME_TYPES.includes(attachment.mimeType) ||
    (attachment.fileSize !== undefined &&
      attachment.fileSize > MAX_ATTACHMENT_BYTES) ||
    session.data.attachments.length >=
      (session.action === "EXPENSE"
        ? MAX_EXPENSE_ATTACHMENTS
        : MAX_PURCHASE_ATTACHMENTS) ||
    totalBytes + (attachment.fileSize ?? 0) > MAX_TOTAL_ATTACHMENT_BYTES ||
    attachment.messageId <= (session.attachmentAfterMessageId ?? 0) ||
    session.data.attachments.some(
      (file) => file.messageId === attachment.messageId
    )
  ) {
    return false
  }
  session.data.attachments.push(attachment)
  session.revision++
  return true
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
