import {
  AvailabilityAccount,
  CostCenter,
  FinancialConcept,
  FinancialRecordSource,
  FinancialRecordStatus,
  FinancialRecordType,
} from "@/Financial/domain"

export type CreateFinanceRecord = {
  financialRecordId?: string
  operationId?: string
  operationFingerprint?: string
  financialConcept?: FinancialConcept
  type: FinancialRecordType
  churchId: string
  amount: number
  date: Date
  createdBy: string
  status: FinancialRecordStatus
  source: FinancialRecordSource
  availabilityAccount: AvailabilityAccount
  description?: string
  voucher?: string
  costCenter?: CostCenter
  reference?: {
    type: string
    entityId: string
  }
  recurringPaymentId?: string
  recurringCompetence?: string
  bankingExternalReference?: string
}
