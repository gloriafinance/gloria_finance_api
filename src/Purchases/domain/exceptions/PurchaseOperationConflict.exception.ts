import { DomainException } from "@/Shared/domain/exceptions/domain-exception"

export class PurchaseOperationConflict extends DomainException {
  name = "PURCHASE_OPERATION_CONFLICT"
  message: string

  constructor(operationId: string) {
    super()
    this.message = `Purchase operation ${operationId} was already registered with incompatible data`
  }
}
