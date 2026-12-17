import { DomainException } from "@/Shared/domain"

export class InvalidPurchaseItemTotal extends DomainException {
  message = "Purchase item total must be a finite, non-negative number"
  name = "PURCHASE_ITEM_TOTAL_INVALID"
}
