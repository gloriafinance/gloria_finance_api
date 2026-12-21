import { DomainException } from "@/Shared/domain"

export class FinancialRecordOperationConflict extends DomainException {
  name = "FINANCIAL_RECORD_OPERATION_CONFLICT"
  message =
    "The financial record identity is already associated with different financial data"
}
