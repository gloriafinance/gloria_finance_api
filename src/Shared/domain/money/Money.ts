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
