import { DebtorType } from "./enums/DebtorType.enum"
import { AccountsReceivableStatus } from "./enums/AccountsReceivableStatus.enum"

import { IdentifyEntity } from "@/Shared/adapter"
import { DateBR } from "@/Shared/helpers"
import type { ICreateAccountReceivable } from "./interfaces/CreateAccountReceivable.interface"

import {
  AmountValue,
  type Installments,
  InstallmentsStatus,
  PaymentAmountExceedsPending,
  fromCents,
  toCents,
} from "@/Shared/domain"
import {
  AggregateRoot,
  type AggregateRelations,
} from "@abejarano/ts-mongodb-criteria"
import { AccountReceivableType } from "./enums/AccountReceivableType.enum"
import { FinancialConcept } from "@/Financial/domain"

type Debtor = {
  debtorType: DebtorType
  debtorDNI: string
  name: string
  phone: string
  email: string
  address: string
}

export class AccountReceivable extends AggregateRoot {
  static collectionName(): string {
    return "accounts_receivable"
  }

  static relations(): AggregateRelations {
    return {}
  }

  protected amountTotal: number
  protected amountPaid: number
  private type: AccountReceivableType
  private debtor: Debtor
  private accountReceivableId: string
  private churchId: string
  private description: string
  private amountPending: number
  private status: AccountsReceivableStatus
  private installments: Installments[]
  private token: string
  private createdAt: Date
  private updatedAt: Date
  private contract?: string
  private financialConcept: FinancialConcept
  private createdBy: string
  private symbol: string

  static create(params: Partial<ICreateAccountReceivable>): AccountReceivable {
    const {
      debtor,
      churchId,
      description,
      amountPaid,
      amountPending,
      installments,
      type,
      financialConcept,
      createdBy,
      symbol,
    } = params

    const accountReceivable: AccountReceivable = new AccountReceivable()
    accountReceivable.accountReceivableId =
      IdentifyEntity.get(`accountReceivable`)
    accountReceivable.churchId = churchId!
    accountReceivable.description = description || ""
    accountReceivable.type = type!
    accountReceivable.symbol = symbol!

    accountReceivable.amountPaid = amountPaid!
    accountReceivable.amountPending = amountPending!
    accountReceivable.status = AccountsReceivableStatus.PENDING_ACCEPTANCE

    let amountTotal: number = 0
    accountReceivable.installments = installments!.map((i) => {
      amountTotal += Number(i.amount)

      return {
        ...i,
        dueDate: new Date(i.dueDate),
        paymentDate: i.paymentDate ? new Date(i.paymentDate) : undefined,
        installmentId: i.installmentId || IdentifyEntity.get(`installment`),
        status: InstallmentsStatus.PENDING,
      }
    })

    accountReceivable.amountTotal = amountTotal
    accountReceivable.amountPaid = 0
    accountReceivable.amountPending = accountReceivable.amountTotal

    accountReceivable.createdAt = DateBR()
    accountReceivable.updatedAt = DateBR()

    if (debtor) {
      accountReceivable.debtor = {
        phone: debtor.phone,
        debtorType: debtor.debtorType,
        debtorDNI: debtor.debtorDNI || IdentifyEntity.get(`debtor`),
        name: debtor.name,
        email: debtor.email,
        address: debtor.address,
      }
    }

    accountReceivable.token = Buffer.from(
      JSON.stringify(accountReceivable.toPrimitives())
    ).toString("base64")

    accountReceivable.financialConcept = financialConcept!
    accountReceivable.createdBy = createdBy!

    return accountReceivable
  }

  static fromPrimitives(params: any): AccountReceivable {
    const accountReceivable: AccountReceivable = new AccountReceivable()
    accountReceivable.installments = (params.installments ?? []).map(
      (installment: Installments) => ({
        ...installment,
        dueDate: installment?.dueDate
          ? new Date(installment.dueDate)
          : undefined,
        paymentDate: installment?.paymentDate
          ? new Date(installment.paymentDate)
          : undefined,
      })
    )
    accountReceivable.accountReceivableId = params.accountReceivableId
    accountReceivable.churchId = params.churchId
    accountReceivable.description = params.description
    accountReceivable.amountTotal = params.amountTotal
    accountReceivable.amountPaid = params.amountPaid
    accountReceivable.amountPending = params.amountPending
    accountReceivable.status = params.status
    accountReceivable.createdAt = params.createdAt
    accountReceivable.updatedAt = params.updatedAt
    accountReceivable.debtor = params.debtor
    accountReceivable.token = params.token
    accountReceivable.type = params.type
    accountReceivable.financialConcept = FinancialConcept.fromPrimitives(
      params.financialConcept
    )
    accountReceivable.createdBy = params.createdBy || ""
    accountReceivable.symbol = params.symbol || "R$"

    return accountReceivable
  }

  getAccountReceivableId(): string {
    return this.accountReceivableId
  }
  getCreatedBy() {
    return this.createdBy
  }

  getType(): AccountReceivableType {
    return this.type
  }

  getToken(): string {
    return this.token
  }

  getChurchId(): string {
    return this.churchId
  }

  getInstallment(installmentId: string): Installments | undefined {
    return this.installments.find((i) => i.installmentId === installmentId)
  }

  getInstallments(): Installments[] {
    return this.installments
  }

  markInstallmentInReview(installmentId: string): void {
    const installment = this.getInstallment(installmentId)

    if (!installment) {
      return
    }

    installment.amountPaid = installment.amountPaid ?? 0
    installment.amountPending = installment.amountPending ?? installment.amount
    installment.status = InstallmentsStatus.IN_REVIEW
    this.updatedAt = DateBR()
  }

  getDescription(): string {
    return this.description
  }

  getDebtor(): Debtor {
    return this.debtor
  }

  updateAmount(amountPaid: AmountValue) {
    const paidCents = toCents(amountPaid.getValue())
    const pendingCents = toCents(this.amountPending)

    if (paidCents > pendingCents) {
      throw new PaymentAmountExceedsPending()
    }

    this.amountPaid = fromCents(toCents(this.amountPaid) + paidCents)
    this.amountPending = fromCents(pendingCents - paidCents)

    if (this.amountPending === 0) {
      this.status = AccountsReceivableStatus.PAID
    }

    this.updatedAt = DateBR()
  }

  getAmountTotal(): number {
    return this.amountTotal
  }

  getAmountPending() {
    return this.amountPending
  }

  getStatus() {
    return this.status
  }

  getDueDate(): Date {
    return this.installments[this.installments.length - 1]!.dueDate
  }

  accountAccepted(isAccepted: boolean) {
    isAccepted
      ? (this.status = AccountsReceivableStatus.PENDING)
      : (this.status = AccountsReceivableStatus.DENIED)
    this.updatedAt = DateBR()
  }

  setContract(contract: string) {
    this.contract = contract
  }

  getContract(): string | undefined {
    return this.contract
  }

  getFinancialConcept(): FinancialConcept {
    return this.financialConcept
  }

  toPrimitives() {
    return {
      status: this.status,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
      debtor: {
        ...this.debtor,
      },
      accountReceivableId: this.accountReceivableId,
      churchId: this.churchId,
      description: this.description,
      amountTotal: this.amountTotal,
      amountPaid: this.amountPaid,
      amountPending: this.amountPending,
      installments: this.installments,
      token: this.token,
      contract: this.contract,
      type: this.type,
      financialConcept: this.financialConcept,
      createdBy: this.createdBy,
      symbol: this.symbol,
    }
  }
}
