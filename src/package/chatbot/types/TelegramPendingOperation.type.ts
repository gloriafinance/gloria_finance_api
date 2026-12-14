import type { GloriaAssistanceResponse } from "../services/GloriaAssistance.client"
import type {
  TelegramAction,
  TelegramAttachment,
  TelegramOption,
} from "./TelegramFlow.type"

export type TelegramPendingOperationStatus =
  "PENDING" | "RESOLVED" | "CANCELLED"

export type TelegramPendingOperation = {
  sessionId: string
  requestId: string
  operationType: TelegramAction
  churchId: string
  userId: string
  chatId: string
  telegramUserId: string
  memberId?: string
  costCenterId: string
  availabilityAccountId: string
  description: string
  attachments: TelegramAttachment[]
  assistanceResponse: GloriaAssistanceResponse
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
