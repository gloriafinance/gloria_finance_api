import { DomainException } from "@/Shared/domain"

export class BankingRefundAmountMismatch extends DomainException {
  name = "BANKING_REFUND_AMOUNT_MISMATCH"
  message =
    "The refunded amount differs from the registered income; partial refunds are not supported"
}
