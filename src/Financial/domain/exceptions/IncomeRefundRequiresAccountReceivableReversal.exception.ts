import { DomainException } from "@/Shared/domain"

export class IncomeRefundRequiresAccountReceivableReversal extends DomainException {
  name = "INCOME_REFUND_REQUIRES_ACCOUNT_RECEIVABLE_REVERSAL"
  message =
    "An income tied to an account receivable cannot be refunded until the installment reversal exists"
}
