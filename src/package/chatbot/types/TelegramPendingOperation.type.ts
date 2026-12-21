import type {
  GloriaAssistanceExpenseResponse,
  GloriaAssistancePurchaseResponse,
} from "../services/GloriaAssistance.client"
import type { TelegramAttachment, TelegramOption } from "./TelegramFlow.type"

export type TelegramPendingOperationStatus =
  "PENDING" | "RESOLVED" | "CANCELLED"

type TelegramPendingOperationBase = {
  sessionId: string
  requestId: string
  churchId: string
  userId: string
  chatId: string
  telegramUserId: string
  memberId?: string
  costCenterId: string
  availabilityAccountId: string
  description: string
  attachments: TelegramAttachment[]
  options: TelegramOption[]
  selectedFinancialConcept?: {
    id: string
    name: string
  }
  status: TelegramPendingOperationStatus
  revision: number
  page: number
  createdAt: number
  expiresAt: number
  updatedAt?: number
}

export type TelegramPurchasePendingOperation = TelegramPendingOperationBase & {
  operationType: "PURCHASE"
  assistanceResponse: GloriaAssistancePurchaseResponse
}

export type TelegramExpensePendingOperation = TelegramPendingOperationBase & {
  operationType: "EXPENSE"
  assistanceResponse: GloriaAssistanceExpenseResponse
}

export type TelegramPendingOperation =
  TelegramPurchasePendingOperation | TelegramExpensePendingOperation
