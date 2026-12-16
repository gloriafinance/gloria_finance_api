import { AccountType } from "@/FinanceConfig/domain"
import type { PurchaseItem } from "../types/PurchaseItem.type"

export type Purchase = {
  purchaseId: string
  financialConceptId: string
  churchId: string
  purchaseDate: Date
  total: number
  tax: number
  description: string
  invoice: string
  availabilityAccount: {
    accountName: string
    accountType: AccountType
  }
  items: PurchaseItem[]
  costCenter: {
    costCenterId: string
    name: string
  }
  accountPayable: {
    accountPayableId: string
    amountPaid: number
    amountTotal: number
    installments: {
      installments: number
      installmentsPaid: number
    }
  }
  paymentType: "cash" | "credit"
}
