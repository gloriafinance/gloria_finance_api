/**
 * Error payload for amounts with more than two decimals.
 *
 * Money enters the API as a cent-precision amount; accepting `99.999` would
 * round the money actually applied to an installment away from the amount
 * recorded in the financial ledger.
 */
export const centPrecisionError = (field: string) => ({
  [field]: {
    message: "O valor deve ter no máximo duas casas decimais.",
    rule: "cent_precision",
  },
})
