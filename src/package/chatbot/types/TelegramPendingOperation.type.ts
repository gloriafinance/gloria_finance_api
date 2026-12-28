import type {
  GloriaAssistanceExpenseResponse,
  GloriaAssistanceIncomeBankResponse,
  GloriaAssistanceIncomeCashResponse,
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
  costCenterId: string
  operationType: "PURCHASE"
  assistanceResponse: GloriaAssistancePurchaseResponse
}

export type TelegramExpensePendingOperation = TelegramPendingOperationBase & {
  costCenterId: string
  operationType: "EXPENSE"
  assistanceResponse: GloriaAssistanceExpenseResponse
}

export type TelegramIncomePendingOperation = TelegramPendingOperationBase & {
  operationType: "INCOME"
  country: string
} & (
    | {
        incomeMode: "CASH"
        receivedAmount: string
        receivedDate: string
        assistanceResponse: GloriaAssistanceIncomeCashResponse
      }
    | {
        incomeMode: "BANK"
        assistanceResponse: GloriaAssistanceIncomeBankResponse
      }
  )
export type TelegramPendingOperation =
  | TelegramIncomePendingOperation
  | TelegramPurchasePendingOperation
  | TelegramExpensePendingOperation
