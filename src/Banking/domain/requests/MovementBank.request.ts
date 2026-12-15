import { TypeBankingOperation } from "../enums/TypeBankingOperation.enum"

export type MovementBankRequest = {
  financialRecordId?: string
  amount: number
  bankingOperation: TypeBankingOperation
  concept: string
  bankId: string
  createdAt?: Date
}
