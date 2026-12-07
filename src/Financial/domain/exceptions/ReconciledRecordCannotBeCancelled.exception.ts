import { DomainException } from "@/Shared/domain"

/**
 * A reconciled record cannot be cancelled manually.
 *
 * A confirmed provider cancellation has a separate, identity-checked transition.
 */
export class ReconciledRecordCannotBeCancelled extends DomainException {
  name = "RECONCILED_RECORD_CANNOT_BE_CANCELLED"
  message = "A reconciled financial record cannot be cancelled manually"
}
