import { describe, expect, it } from "bun:test"
import { CostCenter } from "@/FinanceConfig/domain"
import { Purchase } from "@/Purchases/domain"

describe("Purchase deterministic identity", () => {
  it("uses the same purchase identity for the same church and Assistance session", () => {
    const first = Purchase.deterministicPurchaseId("church-1", "session-1")
    const retry = Purchase.deterministicPurchaseId("church-1", "session-1")

    expect(first).toBe(retry)
    expect(first).toMatch(/^urn:purchase:[a-f0-9]{64}$/)
  })

  it("isolates the same session between churches", () => {
    expect(Purchase.deterministicPurchaseId("church-1", "session-1")).not.toBe(
      Purchase.deterministicPurchaseId("church-2", "session-1")
    )
  })

  it("keeps credit purchases on their existing random identity path", () => {
    const purchase = Purchase.create(
      "church-1",
      new Date("2026-01-01T00:00:00.000Z"),
      100,
      0,
      "Credit purchase",
      "voucher",
      CostCenter.fromPrimitives({
        costCenterId: "cost-center-1",
        name: "Cost Center",
      }),
      [],
      "user-1",
      "credit",
      undefined,
      {
        accountPayableId: "account-payable-1",
        amountPaid: 0,
        amountTotal: 100,
        installments: { installments: 1, installmentsPaid: 0 },
      },
      "assistance-session-1"
    )

    expect(purchase.getPurchaseId()).not.toBe(
      Purchase.deterministicPurchaseId("church-1", "assistance-session-1")
    )
  })

  it("matches equivalent items independently of object property order", () => {
    const purchase = Purchase.create(
      "church-1",
      new Date("2026-01-01T00:00:00.000Z"),
      100,
      0,
      "Cash purchase",
      "voucher",
      CostCenter.fromPrimitives({
        costCenterId: "cost-center-1",
        name: "Cost Center",
      }),
      [{ quantity: 1, price: 100, name: "Item" }],
      "user-1",
      "cash"
    )

    expect(
      purchase.matchesRequest({
        churchId: "church-1",
        purchaseDate: new Date("2026-01-01T00:00:00.000Z"),
        total: 100,
        tax: 0,
        description: "Cash purchase",
        invoice: "voucher",
        costCenterId: "cost-center-1",
        items: [{ name: "Item", price: 100, quantity: 1 }],
      })
    ).toBe(true)
  })

  it("rejects items with different values or array length", () => {
    const purchase = Purchase.create(
      "church-1",
      new Date("2026-01-01T00:00:00.000Z"),
      100,
      0,
      "Cash purchase",
      "voucher",
      CostCenter.fromPrimitives({
        costCenterId: "cost-center-1",
        name: "Cost Center",
      }),
      [{ quantity: 1, price: 100, name: "Item" }],
      "user-1",
      "cash"
    )

    const request = {
      churchId: "church-1",
      purchaseDate: new Date("2026-01-01T00:00:00.000Z"),
      total: 100,
      tax: 0,
      description: "Cash purchase",
      invoice: "voucher",
      costCenterId: "cost-center-1",
    }

    expect(
      purchase.matchesRequest({
        ...request,
        items: [{ name: "Other item", price: 100, quantity: 1 }],
      })
    ).toBe(false)
    expect(
      purchase.matchesRequest({
        ...request,
        items: [{ name: "Item", price: 101, quantity: 1 }],
      })
    ).toBe(false)
    expect(
      purchase.matchesRequest({
        ...request,
        items: [
          { name: "Item", price: 100, quantity: 1 },
          { name: "Second item", price: 1, quantity: 1 },
        ],
      })
    ).toBe(false)
  })
})
