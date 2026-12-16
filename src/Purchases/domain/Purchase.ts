import {
  AccountType,
  AvailabilityAccount,
  CostCenter,
} from "@/Financial/domain"
import { IdentifyEntity } from "@/Shared/adapter"
import {
  AggregateRoot,
  type AggregateRelations,
} from "@abejarano/ts-mongodb-criteria"
import { DateBR } from "@/Shared/helpers"
import { createHash } from "node:crypto"
import { InvalidPurchaseItemTotal } from "./exceptions/InvalidPurchaseItemTotal.exception"
import type { PurchaseItem } from "./types/PurchaseItem.type"

const GLORIA_ASSISTANCE_PURCHASE_OPERATION = "PURCHASE"

export class Purchase extends AggregateRoot {
  static collectionName(): string {
    return "purchases"
  }

  static relations(): AggregateRelations {
    return {}
  }

  private purchaseId: string
  private churchId: string
  private purchaseDate: Date
  private total: number
  private tax: number
  private description: string
  private invoice: string
  private availabilityAccount?: {
    accountName: string
    accountType: AccountType
  }
  private items: PurchaseItem[]
  private costCenter: {
    costCenterId: string
    name: string
  }
  private createdAt: Date
  private createdBy?: string
  private paymentType: "cash" | "credit"
  private accountPayable: {
    accountPayableId: string
    amountPaid: number
    amountTotal: number
    installments: {
      installments: number
      installmentsPaid: number
    }
  }

  static create(
    churchId: string,
    purchaseDate: Date,
    total: number,
    tax: number,
    description: string,
    invoice: string,
    costCenter: CostCenter,
    items: PurchaseItem[],
    createdBy: string,
    paymentType: "cash" | "credit",
    availabilityAccount?: AvailabilityAccount,
    accountPayable?: {
      accountPayableId: string
      amountPaid: number
      amountTotal: number
      installments: {
        installments: number
        installmentsPaid: number
      }
    },
    sessionId?: string
  ): Purchase {
    for (const item of items) {
      if (
        item.total !== undefined &&
        (!Number.isFinite(item.total) || item.total < 0)
      ) {
        throw new InvalidPurchaseItemTotal()
      }
    }

    const p: Purchase = new Purchase()

    p.purchaseId =
      paymentType === "cash" && sessionId
        ? Purchase.deterministicPurchaseId(churchId, sessionId)
        : IdentifyEntity.get(`purchase`)
    p.churchId = churchId
    p.purchaseDate = purchaseDate
    p.total = total
    p.tax = tax
    p.description = description
    p.invoice = invoice
    if (availabilityAccount) {
      p.availabilityAccount = {
        accountName: availabilityAccount.getAccountName(),
        accountType: availabilityAccount.getType(),
      }
    }

    if (accountPayable) {
      p.accountPayable = accountPayable
    }

    p.items = items
    p.costCenter = {
      costCenterId: costCenter.getCostCenterId(),
      name: costCenter.getCostCenterName(),
    }
    p.createdAt = DateBR()
    p.createdBy = createdBy
    p.paymentType = paymentType ?? "cash"

    return p
  }

  static deterministicPurchaseId(churchId: string, sessionId: string): string {
    const serializedIdentity = JSON.stringify([
      ["churchId", churchId],
      ["sessionId", sessionId],
      ["operationType", GLORIA_ASSISTANCE_PURCHASE_OPERATION],
    ])

    const digest = createHash("sha256")
      .update(serializedIdentity, "utf8")
      .digest("hex")

    return `urn:purchase:${digest}`
  }

  matchesRequest(request: {
    churchId: string
    purchaseDate: Date
    total: number
    tax: number
    description: string
    invoice: string
    items: PurchaseItem[]
    costCenterId: string
  }): boolean {
    return (
      this.churchId === request.churchId &&
      new Date(this.purchaseDate).getTime() ===
        new Date(request.purchaseDate).getTime() &&
      this.total === Number(request.total) &&
      this.tax === Number(request.tax) &&
      this.description === request.description &&
      this.invoice === request.invoice &&
      this.costCenter?.costCenterId === request.costCenterId &&
      this.items.length === request.items.length &&
      this.items.every((item, index) => {
        const requestItem = request.items[index]
        return (
          requestItem !== undefined &&
          item.name === requestItem.name &&
          item.quantity === requestItem.quantity &&
          item.price === requestItem.price &&
          item.total === requestItem.total
        )
      })
    )
  }

  static fromPrimitives(plainData: any): Purchase {
    const p: Purchase = new Purchase()

    p.purchaseId = plainData.purchaseId
    p.churchId = plainData.churchId
    p.purchaseDate = plainData.purchaseDate
    p.total = plainData.total
    p.tax = plainData.tax
    p.description = plainData.description
    p.invoice = plainData.invoice
    p.availabilityAccount = plainData.availabilityAccount || {
      accountName: "N/A",
      accountType: "N/A",
    }
    p.items = plainData.items
    p.costCenter = plainData.costCenter
    p.createdAt = plainData.createdAt || plainData.purchaseDate
    p.createdBy = plainData.createdBy || ""
    p.paymentType = plainData?.paymentType || "cash"
    p.accountPayable = plainData.accountPayable

    return p
  }

  getPurchaseId() {
    return this.purchaseId
  }

  getInvoiceFile() {
    return this.invoice
  }

  setAccountPayable(params: {
    accountPayableId: string
    amountPaid: number
    amountTotal: number
    installments: {
      installments: number
      installmentsPaid: number
    }
  }) {
    this.accountPayable = params
  }

  toPrimitives() {
    return {
      purchaseId: this.purchaseId,
      churchId: this.churchId,
      purchaseDate: this.purchaseDate,
      total: this.total,
      tax: this.tax,
      description: this.description,
      invoice: this.invoice,
      availabilityAccount: this.availabilityAccount,
      items: this.items,
      costCenter: this.costCenter,
      createdAt: this.createdAt,
      createdBy: this.createdBy,
      paymentType: this.paymentType,
      accountPayable: this.accountPayable,
    }
  }
}
