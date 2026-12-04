import {
  type Installments,
  InstallmentsStatus,
  InvalidPaymentAmount,
  fromCents,
  hasCentPrecision,
  toCents,
} from "@/Shared/domain"
import { DateBR } from "@/Shared/helpers"

export const PayInstallment = (
  installment: Installments,
  amountTransferred: number,
  logger: any
): number => {
  if (!hasCentPrecision(amountTransferred)) {
    throw new InvalidPaymentAmount(amountTransferred)
  }

  if (installment.status === InstallmentsStatus.PAID) {
    installment.paymentDate = installment.paymentDate ?? DateBR()
    logger.debug(`Installment ${installment.installmentId} already paid`)
    return amountTransferred
  }

  logger.info(
    `Installment ${installment.installmentId} is was ${installment.status!.toLowerCase()} payment`
  )

  const pendingCents = toCents(installment.amountPending ?? installment.amount)
  const paidCents = toCents(installment.amountPaid ?? 0)
  const transferredCents = toCents(amountTransferred)
  const appliedCents = Math.min(transferredCents, pendingCents)

  installment.status =
    appliedCents === pendingCents
      ? InstallmentsStatus.PAID
      : InstallmentsStatus.PARTIAL

  installment.paymentDate = DateBR()
  installment.amountPending = fromCents(pendingCents - appliedCents)
  installment.amountPaid = fromCents(paidCents + appliedCents)

  logger.info(`Installment ${installment.installmentId} updated`, installment)

  return fromCents(transferredCents - appliedCents)
}
