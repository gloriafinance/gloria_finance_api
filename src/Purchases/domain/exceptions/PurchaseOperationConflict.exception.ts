import { DomainException } from "@/Shared/domain"

export class PurchaseOperationConflict extends DomainException {
  name = "PURCHASE_OPERATION_CONFLICT"
  message = "Purchase operation identity is already linked to different data"

  constructor(message?: string) {
    super()
    if (message) this.message = message
  }
}
