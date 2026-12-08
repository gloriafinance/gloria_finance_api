import { DomainException } from "@/Shared/domain"

export class ContributionRefundRequiresBankConfirmation extends DomainException {
  name = "CONTRIBUTION_REFUND_REQUIRES_BANK_CONFIRMATION"
  message =
    "A contribution can only be marked as refunded by a confirmed banking cancellation"
}
