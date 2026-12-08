import { DomainException } from "@/Shared/domain"

export class ContributionCannotBeRefunded extends DomainException {
  name = "CONTRIBUTION_CANNOT_BE_REFUNDED"
  message = "Only a processed contribution can be marked as refunded"
}
