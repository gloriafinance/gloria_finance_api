type PurchaseItemTotalError = {
  message: string
  rule: "purchase_item_total"
}

export type PurchaseItemTotalDeserialization =
  | { valid: true; items: unknown }
  | { valid: false; errors: Record<string, PurchaseItemTotalError> }

const DECIMAL_PATTERN = /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/

export function deserializePurchaseItemTotals(
  items: unknown
): PurchaseItemTotalDeserialization {
  if (!Array.isArray(items)) {
    return { valid: true, items }
  }

  const errors: Record<string, PurchaseItemTotalError> = {}
  const deserializedItems = items.map((item, index) => {
    if (!isRecord(item) || !hasOwnProperty(item, "total")) {
      return item
    }

    const rawTotal = item.total
    if (typeof rawTotal === "number") {
      if (isValidTotal(rawTotal)) return item

      errors[`items.${index}.total`] = invalidTotalError()
      return item
    }

    if (typeof rawTotal !== "string" || !DECIMAL_PATTERN.test(rawTotal)) {
      errors[`items.${index}.total`] = invalidTotalError()
      return item
    }

    const total = Number(rawTotal)
    if (!isValidTotal(total)) {
      errors[`items.${index}.total`] = invalidTotalError()
      return item
    }

    return { ...item, total }
  })

  if (Object.keys(errors).length > 0) {
    return { valid: false, errors }
  }

  return { valid: true, items: deserializedItems }
}

function isValidTotal(value: number): boolean {
  return Number.isFinite(value) && value >= 0
}

function invalidTotalError(): PurchaseItemTotalError {
  return {
    message: "The items.*.total must be a finite, non-negative number.",
    rule: "purchase_item_total",
  }
}

function hasOwnProperty(
  value: Record<string, unknown>,
  property: string
): boolean {
  return Object.prototype.hasOwnProperty.call(value, property)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
