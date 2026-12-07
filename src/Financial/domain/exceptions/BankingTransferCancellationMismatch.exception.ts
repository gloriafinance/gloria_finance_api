import { DomainException } from "@/Shared/domain"

export class BankingTransferCancellationMismatch extends DomainException {
  name = "BANKING_TRANSFER_CANCELLATION_MISMATCH"
  message =
    "The financial record does not match the confirmed banking cancellation"
}
