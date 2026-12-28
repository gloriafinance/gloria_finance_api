import { AccountReceivableType, DebtorType } from "@/AccountsReceivable/domain"

export type AccountReceivableRequest = {
  debtor: {
    debtorType: DebtorType
    debtorDNI: string
    name: string
    phone: string
    email: string
    address: string
  }
  churchId: string
  description: string
  installments: {
    amount: number
    dueDate: Date
  }[]
  type: AccountReceivableType
  financialConceptId: string
  createdBy: string
  symbol: string
  availabilityAccountId: string
}
