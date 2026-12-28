import type { AssistanceIncomeMode } from "../services/AssistanceContract"

export type TelegramAction = "PURCHASE" | "INCOME" | "EXPENSE"

/** Actions reachable from the chat menu. */
export const TELEGRAM_AVAILABLE_ACTIONS: readonly TelegramAction[] = [
  "PURCHASE",
  "EXPENSE",
  "INCOME",
]

export type CatalogStep =
  "COST_CENTER" | "AVAILABILITY_ACCOUNT" | "FINANCIAL_CONCEPT"
export type TelegramStep =
  | CatalogStep
  | "DESCRIPTION"
  | "ATTACHMENTS"
  | "INCOME_AMOUNT"
  | "INCOME_DATE_CHOICE"
  | "INCOME_DATE"

export const TELEGRAM_PERMISSIONS: Record<TelegramAction, string> = {
  PURCHASE: "purchases:manage",
  INCOME: "financial_records:create",
  EXPENSE: "financial_records:create",
}

export type TelegramAttachment = {
  fileId: string
  mimeType: string
  fileSize?: number
  messageId: number
}

export type TelegramOption = {
  id: string
  label: string
  incomeMode?: AssistanceIncomeMode
  description?: string
}

export type TelegramActor = {
  churchId: string
  userId: string
  chatId: string
  telegramUserId: string
  memberId?: string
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

export type TelegramSessionData = {
  incomeMode?: AssistanceIncomeMode
  receivedAmount?: string
  receivedDate?: string
  costCenterId?: string
  availabilityAccountId?: string
  financialConceptId?: string
  description?: string
  attachments: TelegramAttachment[]
}

export type TelegramSession = TelegramActor & {
  sessionId: string
  action: TelegramAction
  lang: string
  country: string
  stepIndex: number
  revision: number
  page: number
  options: TelegramOption[]
  data: TelegramSessionData
  ready: boolean
  attachmentAfterMessageId?: number
}

export type TelegramAssistanceJobData = TelegramSession & {
  /** Request identifier created by the ERP HTTP request context. */
  requestId: string
  /** Stable correlation identifier for the conversational operation. */
  correlationId: string
  /** BullMQ job identifier, kept separate from the session identifier. */
  jobId: string
}

export const MAX_PURCHASE_ATTACHMENTS = 10
export const MAX_EXPENSE_ATTACHMENTS = 1
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024
export const MAX_TOTAL_ATTACHMENT_BYTES = 20 * 1024 * 1024
export const ATTACHMENT_MIME_TYPES = ["image/jpeg", "image/png"]
export const DESCRIPTION_MIN_LENGTH = 3
export const DESCRIPTION_MAX_LENGTH = 160
export const PAGE_SIZE = 8
