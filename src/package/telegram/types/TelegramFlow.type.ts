export type TelegramAction =
  "REGISTER_PURCHASE" | "REGISTER_INCOME" | "REGISTER_EXPENSE"

export type CatalogStep =
  "COST_CENTER" | "AVAILABILITY_ACCOUNT" | "FINANCIAL_CONCEPT"
export type TelegramStep = CatalogStep | "ATTACHMENTS"

export const TELEGRAM_FLOWS: Record<TelegramAction, readonly TelegramStep[]> = {
  REGISTER_PURCHASE: ["COST_CENTER", "AVAILABILITY_ACCOUNT", "ATTACHMENTS"],
  REGISTER_INCOME: ["FINANCIAL_CONCEPT", "AVAILABILITY_ACCOUNT", "ATTACHMENTS"],
  REGISTER_EXPENSE: [
    "FINANCIAL_CONCEPT",
    "COST_CENTER",
    "AVAILABILITY_ACCOUNT",
    "ATTACHMENTS",
  ],
}

export const TELEGRAM_PERMISSIONS: Record<
  TelegramAction,
  readonly [string, string]
> = {
  REGISTER_PURCHASE: ["purchases:manage", "purchases:*"],
  REGISTER_INCOME: ["financial_records:create", "financial_records:*"],
  REGISTER_EXPENSE: ["financial_records:create", "financial_records:*"],
}

export type TelegramAttachment = {
  fileId: string
  mimeType: string
  fileSize?: number
  messageId: number
}

export type TelegramOption = { id: string; label: string }

export type TelegramActor = {
  churchId: string
  userId: string
  chatId: string
  telegramUserId: string
}

export type TelegramEvent = {
  updateId: number
  chatId: string
  telegramUserId: string
  lang: string
  messageId: number
  text?: string
  attachment?: TelegramAttachment
  callback?: { id: string; data?: string }
}

export type TelegramSession = TelegramActor & {
  sessionId: string
  action: TelegramAction
  lang: string
  stepIndex: number
  revision: number
  page: number
  options: TelegramOption[]
  data: {
    costCenterId?: string
    availabilityAccountId?: string
    financialConceptId?: string
    attachments: TelegramAttachment[]
  }
  ready: boolean
  attachmentAfterMessageId?: number
}

export const MAX_ATTACHMENTS = 5
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024
export const ATTACHMENT_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "application/pdf",
]
export const PAGE_SIZE = 8

export function currentStep(session: TelegramSession): TelegramStep {
  const step = TELEGRAM_FLOWS[session.action][session.stepIndex]
  if (!step) throw new Error("Invalid Telegram conversation step")
  return step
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

export function setSelection(
  session: TelegramSession,
  step: CatalogStep,
  id: string
) {
  const fields = {
    COST_CENTER: "costCenterId",
    AVAILABILITY_ACCOUNT: "availabilityAccountId",
    FINANCIAL_CONCEPT: "financialConceptId",
  } as const
  session.data[fields[step]] = id
}

export function isComplete(session: TelegramSession): boolean {
  const fields = {
    COST_CENTER: session.data.costCenterId,
    AVAILABILITY_ACCOUNT: session.data.availabilityAccountId,
    FINANCIAL_CONCEPT: session.data.financialConceptId,
    ATTACHMENTS: session.data.attachments.length > 0,
  }
  return TELEGRAM_FLOWS[session.action].every((step) => Boolean(fields[step]))
}

export function appendAttachment(
  session: TelegramSession,
  attachment: TelegramAttachment
): boolean {
  if (
    !ATTACHMENT_MIME_TYPES.includes(attachment.mimeType) ||
    (attachment.fileSize !== undefined &&
      attachment.fileSize > MAX_ATTACHMENT_BYTES) ||
    session.data.attachments.length >= MAX_ATTACHMENTS ||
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
