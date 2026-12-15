import { DomainException } from "@/Shared/domain"

export class FinancialRecordOperationConflict extends DomainException {
  name = "FINANCIAL_RECORD_OPERATION_CONFLICT"
  message: string

  constructor(operationId: string) {
    super()
    this.message = `Financial record operation ${operationId} was already registered with incompatible data`
  }
}
