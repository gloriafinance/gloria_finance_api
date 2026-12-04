const CENTS_PER_UNIT = 100

/**
 * Converts a monetary amount to integer cents.
 *
 * Money is stored as a double, so subtracting amounts like `3240 - 3230`
 * produces residues such as `1.13e-13`. All money arithmetic must run in
 * cents and be converted back to a two-decimal amount.
 */
export const toCents = (amount: number): number =>
  Math.round(amount * CENTS_PER_UNIT)

/** Converts integer cents back to a two-decimal monetary amount. */
export const fromCents = (cents: number): number => cents / CENTS_PER_UNIT

/**
 * Whether an amount is already expressed in cents (at most two decimals).
 *
 * Amounts with sub-cent decimals (99.999) must be rejected instead of
 * rounded: rounding them would settle an installment for more money than the
 * amount recorded in the financial ledger.
 */
export const hasCentPrecision = (amount: number): boolean => {
  if (!Number.isFinite(amount)) {
    return false
  }

  const cents = amount * CENTS_PER_UNIT

  return Math.abs(cents - Math.round(cents)) < 1e-9
}
