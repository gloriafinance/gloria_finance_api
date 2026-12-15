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
import type { PurchaseOperation } from "./PurchaseOperation"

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
  private items: Array<{
    quantity: number
    price: number
    name: string
  }>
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
  private operationId?: string
  private operationType?: string
  private sessionId?: string
  private operationFingerprint?: string

  static create(
    churchId: string,
    purchaseDate: Date,
    total: number,
    tax: number,
    description: string,
    invoice: string,
    costCenter: CostCenter,
    items: Array<{
      quantity: number
      price: number
      name: string
    }>,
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
    operation?: PurchaseOperation
  ): Purchase {
    const p: Purchase = new Purchase()

    p.purchaseId = operation?.operationId ?? IdentifyEntity.get(`purchase`)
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
    p.operationId = operation?.operationId
    p.operationType = operation?.operationType
    p.sessionId = operation?.sessionId
    p.operationFingerprint = operation?.fingerprint

    return p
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
    p.operationId = plainData.operationId
    p.operationType = plainData.operationType
    p.sessionId = plainData.sessionId
    p.operationFingerprint = plainData.operationFingerprint

    return p
  }

  getPurchaseId() {
    return this.purchaseId
  }

  getInvoiceFile() {
    return this.invoice
  }

  getChurchId(): string {
    return this.churchId
  }

  getPurchaseDate(): Date {
    return this.purchaseDate
  }

  getTotal(): number {
    return this.total
  }

  getDescription(): string {
    return this.description
  }

  getCreatedBy(): string | undefined {
    return this.createdBy
  }

  getOperationId(): string | undefined {
    return this.operationId
  }

  getOperationFingerprint(): string | undefined {
    return this.operationFingerprint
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
      operationId: this.operationId,
      operationType: this.operationType,
      sessionId: this.sessionId,
      operationFingerprint: this.operationFingerprint,
    }
  }
}
