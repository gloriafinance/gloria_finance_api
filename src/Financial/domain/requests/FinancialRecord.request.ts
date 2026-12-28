import {
  CostCenter,
  FinancialConcept,
  FinancialRecordSource,
  FinancialRecordStatus,
  FinancialRecordType,
} from "@/Financial/domain"

export type UpdateStatusFinancialRecordQueue = {
  financialRecord: any
  status: FinancialRecordStatus
}

export type FinancialRecordCreateQueue = {
  financialRecordId?: string
  churchId: string
  amount: number
  description?: string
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

// Validated manual REST input; ownership, actor, source, state and voucher
// are resolved by the server, not part of this request.
export type FinancialRecordRequest = {
  financialConceptId: string
  availabilityAccountId: string
  amount: number
  date: Date
  description?: string
  costCenterId?: string
}
