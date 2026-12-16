import {
  CostCenter,
  FinancialConcept,
  FinancialRecordSource,
  FinancialRecordStatus,
  FinancialRecordType,
} from "@/Financial/domain"

export type BankingOperationType = "DEPOSIT" | "WITHDRAWAL" | "INTEREST"

export type UpdateStatusFinancialRecordQueue = {
  financialRecord: any
  status: FinancialRecordStatus
}

export type FinancialRecordCreateQueue = {
  financialRecordId?: string
  churchId: string
  amount: number
  description: string
  date: Date
  financialRecordType: FinancialRecordType
  source: FinancialRecordSource
  status: FinancialRecordStatus
  costCenter?: CostCenter
  financialConcept: FinancialConcept
  availabilityAccount?: any
  createdBy: string
  voucher?: string
  reference?: {
    type: string
    entityId: string
  }
  recurringPaymentId?: string
  recurringCompetence?: string
  bankingExternalReference?: string
}

export type FinancialRecordRequest = {
  bankingOperation?: BankingOperationType
  financialConceptId: string
  churchId: string
  amount: number
  date: Date
  availabilityAccountId: string
  voucher?: string
  description?: string
  costCenterId?: string
  source: FinancialRecordSource
  status: FinancialRecordStatus
}
