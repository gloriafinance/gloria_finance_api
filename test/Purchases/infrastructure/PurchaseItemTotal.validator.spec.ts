import { describe, expect, it, jest } from "bun:test"
import PurchaseValidator from "@/Purchases/infrastructure/http/validators/Purchase.validator"
import CreditPurchaseValidator from "@/Purchases/infrastructure/http/validators/CreditPurchase.validator"

const ABSENT = Symbol("absent")

const validators = [
  { name: "cash purchases", validate: PurchaseValidator },
  { name: "credit purchases", validate: CreditPurchaseValidator },
]

function buildMultipartPayload(total: unknown | typeof ABSENT) {
  const payload: Record<string, unknown> = {
    purchaseDate: "2026-01-01",
    total: "85.92",
    tax: "7.50",
    description: "Purchase",
    "items[0][name]": "Produto",
    "items[0][quantity]": "48",
    "items[0][price]": "1.89",
    supplierId: "supplier-1",
    "taxDocument[type]": "INVOICE",
    "taxDocument[date]": "2026-01-01",
    financialConceptId: "concept-1",
    availabilityAccountId: "account-1",
  }

  if (total !== ABSENT) {
    payload["items[0][total]"] = total
  }

  return payload
}

async function runValidator(
  validate: (req: any, res: any, next: any) => Promise<void>,
  total: unknown | typeof ABSENT
) {
  const req = { body: buildMultipartPayload(total) }
  const res = {
    status: jest.fn().mockReturnThis(),
    send: jest.fn(),
  }
  const next = jest.fn()

  await validate(req, res, next)

  return { req, res, next }
}

describe("Purchase item total HTTP deserialization", () => {
  it("converts valid multipart totals to numbers for both purchase validators", async () => {
    const validTotals = [
      ["85.92", 85.92],
      ["0", 0],
      [85.92, 85.92],
      [0, 0],
    ] as const

    for (const validator of validators) {
      for (const [input, expected] of validTotals) {
        const result = await runValidator(validator.validate, input)

        expect(result.next).toHaveBeenCalledTimes(1)
        expect(result.req.body.items[0].total).toBe(expected)
        expect(typeof result.req.body.items[0].total).toBe("number")
      }
    }
  })

  it("allows an omitted multipart total without adding a field", async () => {
    for (const validator of validators) {
      const result = await runValidator(validator.validate, ABSENT)

      expect(result.next).toHaveBeenCalledTimes(1)
      expect(Object.hasOwn(result.req.body.items[0], "total")).toBe(false)
    }
  })

  it("rejects invalid multipart totals before the next middleware", async () => {
    const invalidTotals = [
      "-1",
      "",
      "85.92abc",
      "NaN",
      "Infinity",
      null,
      true,
      [],
      {},
    ]

    for (const validator of validators) {
      for (const input of invalidTotals) {
        const result = await runValidator(validator.validate, input)

        expect(result.res.status).toHaveBeenCalledWith(422)
        expect(result.next).not.toHaveBeenCalled()
      }
    }
  })
})
