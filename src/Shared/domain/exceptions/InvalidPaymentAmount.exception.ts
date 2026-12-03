import { DomainException } from "./domain-exception"

export class InvalidPaymentAmount extends DomainException {
  name = "INVALID_PAYMENT_AMOUNT"
  message: string

  constructor(amount: number) {
    super()
    this.message = `Payment amount ${amount} must have at most two decimals`
  }
}
