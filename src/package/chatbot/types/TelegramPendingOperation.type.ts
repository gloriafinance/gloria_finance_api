import type { GloriaAssistancePurchaseResponse } from "../services/GloriaAssistance.client"
import type { TelegramAttachment, TelegramOption } from "./TelegramFlow.type"

export type TelegramPendingOperationStatus =
  "PENDING" | "RESOLVED" | "CANCELLED"

export type TelegramPendingOperation = {
  sessionId: string
  requestId: string
  operationType: "PURCHASE"
  churchId: string
  userId: string
  chatId: string
  telegramUserId: string
  memberId?: string
  costCenterId: string
  availabilityAccountId: string
  description: string
  attachments: TelegramAttachment[]
  assistanceResponse: GloriaAssistancePurchaseResponse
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
