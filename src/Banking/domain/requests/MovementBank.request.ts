import { TypeBankingOperation } from "../enums/TypeBankingOperation.enum"

export type MovementBankRequest = {
  churchId: string
  amount: number
  bankingOperation: TypeBankingOperation
  concept: string
  bankId: string
  createdAt?: Date
}
