import { DomainException } from "@/Shared/domain"

export class RefundedContributionCannotChangeStatus extends DomainException {
  name = "REFUNDED_CONTRIBUTION_CANNOT_CHANGE_STATUS"
  message =
    "A contribution confirmed as refunded by the bank can no longer change status"
}
