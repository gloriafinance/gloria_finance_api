import { FinancialConcept } from "@/FinanceConfig/domain/FinancialConcept"
import { AccountType } from "@/FinanceConfig/domain/enums/AccountType.enum"
import {
  type AggregateRelations,
  AggregateRoot,
} from "@abejarano/ts-mongodb-criteria"
import { Urn } from "@/Shared/adapter/Urn"
import { type CreateFinanceRecord } from "@/Financial/domain/types/CreateFinanceRecord.type"
import {
  FinancialRecordSource,
  FinancialRecordStatus,
  FinancialRecordType,
} from "./enums/FinancialRecordType.enum"
import { DateBR, StringToDate } from "@/Shared/helpers/date"
import { FinancialConceptRequired } from "@/Financial/domain/exceptions/FinancialConceptRequired.exception.ts"
import { BankingTransferCancellationMismatch } from "./exceptions/BankingTransferCancellationMismatch.exception"

export class FinanceRecord extends AggregateRoot {
  private costCenter?: {
    costCenterId: string
    name: string
  }
  private financialRecordId: string
  private financialConcept: FinancialConcept
  private churchId: string
  private amount: number
  private date: Date
  private type: FinancialRecordType
  private availabilityAccount: {
    availabilityAccountId: string
    accountName: string
    accountType: AccountType
    symbol: string
  }
  private voucher?: string
  private description?: string
  private reference?: {
    type: string
    entityId: string
  }
  private recurringPaymentId?: string
  private recurringCompetence?: string
  private bankingExternalReference?: string
  private status: FinancialRecordStatus
  private source: FinancialRecordSource
  private createdBy: string
  private createdAt: Date
  private updatedAt: Date
  private clearedAt?: Date
  private reconciledAt?: Date

  static collectionName(): string {
    return "financial_records"
  }

  static relations(): AggregateRelations {
    return {}
  }

  static create(params: CreateFinanceRecord): FinanceRecord {
    const {
      financialConcept,
      churchId,
      amount,
      date,
      availabilityAccount,
      description,
      voucher,
      costCenter,
      type,
      status,
      source,
      createdBy,
      reference,
      financialRecordId,
      recurringPaymentId,
      recurringCompetence,
      bankingExternalReference,
    } = params
    const financialRecord: FinanceRecord = new FinanceRecord()
    if (!financialRecordId) {
      financialRecord.financialRecordId = Urn.create({
        entity: "financialRecord",
      })
    } else {
      financialRecord.financialRecordId = financialRecordId
    }

    if (typeof financialConcept === "object") {
      financialRecord.financialConcept =
        FinancialConcept.fromPrimitives(financialConcept)
    } else {
      financialRecord.financialConcept = financialConcept!
    }

    financialRecord.churchId = churchId

    financialRecord.amount =
      type === FinancialRecordType.REVERSAL
        ? -Math.abs(Number(amount))
        : Math.abs(Number(amount))

    financialRecord.date = date
    financialRecord.type = type

    if (!availabilityAccount) {
      throw new Error("FinanceRecord requires an availability account")
    }

    financialRecord.availabilityAccount = {
      availabilityAccountId: availabilityAccount.getAvailabilityAccountId(),
      accountName: availabilityAccount.getAccountName(),
      accountType: availabilityAccount.getType(),
      symbol: availabilityAccount.getSymbol(),
    }

    financialRecord.setStatus(
      availabilityAccount.getType() === AccountType.CASH
        ? FinancialRecordStatus.RECONCILED
        : status
    )

    financialRecord.voucher = voucher
    financialRecord.description = description

    if (costCenter) {
      financialRecord.costCenter = {
        costCenterId: costCenter.getCostCenterId(),
        name: costCenter.getCostCenterName(),
      }
    }

    financialRecord.createdAt = DateBR()
    financialRecord.updatedAt = DateBR()
    financialRecord.source = source
    financialRecord.createdBy = createdBy
    financialRecord.reference = reference
    financialRecord.recurringPaymentId = recurringPaymentId
    financialRecord.recurringCompetence = recurringCompetence
    financialRecord.bankingExternalReference = bankingExternalReference
    financialRecord.setStatus(status)

    return financialRecord
  }

  static fromPrimitives(plainData: any): FinanceRecord {
    const financialRecord: FinanceRecord = new FinanceRecord()
    financialRecord.financialRecordId = plainData.financialRecordId
    if (plainData.financialConcept !== undefined) {
      financialRecord.financialConcept = FinancialConcept.fromPrimitives(
        plainData.financialConcept
      )
    } else if (plainData.type !== FinancialRecordType.REVERSAL) {
      throw new FinancialConceptRequired()
    }

    financialRecord.churchId = plainData.churchId
    financialRecord.amount = plainData.amount
    financialRecord.date = StringToDate(plainData.date)
    financialRecord.type = plainData.type

    //TODO: luego remover esta validación, es momentanea para saber si tenemos algun dato legacy sin availabilityAccount
    if (!plainData.availabilityAccount) {
      throw new Error("Stored FinanceRecord does not have availabilityAccount")
    }

    financialRecord.availabilityAccount = plainData.availabilityAccount
    financialRecord.voucher = plainData?.voucher
    financialRecord.description = plainData.description
    financialRecord.costCenter = plainData?.costCenter
    financialRecord.createdAt = StringToDate(
      plainData.createdAt ?? plainData.date
    )
    financialRecord.updatedAt = StringToDate(
      plainData.updatedAt ?? plainData.date
    )
    financialRecord.source = plainData.source
    financialRecord.createdBy = plainData.createdBy ?? ""
    financialRecord.status = plainData.status
    financialRecord.reference = plainData.reference ?? undefined
    financialRecord.recurringPaymentId = plainData.recurringPaymentId
    financialRecord.recurringCompetence = plainData.recurringCompetence
    financialRecord.bankingExternalReference =
      plainData.bankingExternalReference
    financialRecord.clearedAt =
      plainData.clearedAt === undefined
        ? undefined
        : StringToDate(plainData.clearedAt)
    financialRecord.reconciledAt =
      plainData.reconciledAt === undefined
        ? undefined
        : StringToDate(plainData.reconciledAt)

    return financialRecord
  }

  getFinancialRecordId(): string {
    return this.financialRecordId
  }

  getRecurringPaymentId(): string | undefined {
    return this.recurringPaymentId
  }

  getReference(): { type: string; entityId: string } | undefined {
    return this.reference
  }

  getType(): FinancialRecordType {
    return this.type
  }

  getChurchId(): string {
    return this.churchId
  }

  getAmount(): number {
    return this.amount
  }

  getAvailabilityAccountId(): string {
    return this.availabilityAccount.availabilityAccountId
  }

  getAvailabilityAccount(): {
    availabilityAccountId: string
    accountName: string
    accountType: AccountType
    symbol: string
  } {
    return this.availabilityAccount
  }

  /**
   * Competence (YYYY-MM) the record belongs to when it comes from a recurring
   * payment. `date` is when the money moved, which for a recurring payment can
   * fall in a different month than the one the expense is reported in.
   */
  getRecurringCompetence(): string | undefined {
    return this.recurringCompetence
  }

  getBankingExternalReference(): string | undefined {
    return this.bankingExternalReference
  }

  getDate() {
    return this.date
  }

  getCostCenterId(): string | undefined {
    return this.costCenter?.costCenterId
  }

  getCostCenter() {
    return this.costCenter
  }

  getFinancialConcept() {
    return this.financialConcept
  }

  matchesRequest(request: {
    churchId: string
    amount: number
    date: Date
    type: FinancialRecordType
    financialConceptId?: string
    availabilityAccountId: string
    costCenterId?: string
    reference?: { type: string; entityId: string }
    recurringPaymentId?: string
    recurringCompetence?: string
    bankingExternalReference?: string
  }): boolean {
    const expectedAmount =
      request.type === FinancialRecordType.REVERSAL
        ? -Math.abs(Number(request.amount))
        : Math.abs(Number(request.amount))
    const currentReference = this.reference
    const requestedReference = request.reference

    return (
      this.churchId === request.churchId &&
      this.amount === expectedAmount &&
      this.date.getTime() === request.date.getTime() &&
      this.type === request.type &&
      this.financialConcept?.getFinancialConceptId() ===
        request.financialConceptId &&
      this.availabilityAccount.availabilityAccountId ===
        request.availabilityAccountId &&
      this.costCenter?.costCenterId === request.costCenterId &&
      this.recurringPaymentId === request.recurringPaymentId &&
      this.recurringCompetence === request.recurringCompetence &&
      this.bankingExternalReference === request.bankingExternalReference &&
      ((currentReference === undefined && requestedReference === undefined) ||
        (currentReference?.type === requestedReference?.type &&
          currentReference?.entityId === requestedReference?.entityId))
    )
  }

  setVoucher(voucher: string) {
    this.voucher = voucher
  }

  /**
   * Stored voucher of the fact. For a manual registration it is the mandatory
   * receipt; for a bank execution it is the provider receipt, when there is one.
   */
  getVoucher(): string | undefined {
    return this.voucher
  }

  setStatus(status: FinancialRecordStatus) {
    if (this.status === status) {
      return
    }

    const previousStatus = this.status
    this.status = status
    this.applyStatusSideEffects(status, previousStatus)
  }

  voidAfterBankingCancellation(externalReference: string): void {
    if (
      (this.status !== FinancialRecordStatus.CLEARED &&
        this.status !== FinancialRecordStatus.RECONCILED) ||
      this.bankingExternalReference !== externalReference
    ) {
      throw new BankingTransferCancellationMismatch()
    }

    this.setStatus(FinancialRecordStatus.VOID)
  }

  getStatus(): FinancialRecordStatus {
    return this.status
  }

  /**
   * The money actually left (or entered) the account. `PENDING` means the fact
   * was declared but not yet confirmed, so it is not settled.
   */
  isSettled(): boolean {
    return (
      this.status === FinancialRecordStatus.CLEARED ||
      this.status === FinancialRecordStatus.RECONCILED
    )
  }

  update() {
    this.updatedAt = DateBR()
  }

  getClearedAt(): Date | undefined {
    return this.clearedAt
  }

  getReconciledAt(): Date | undefined {
    return this.reconciledAt
  }

  toPrimitives() {
    return {
      financialConcept: this.financialConcept?.toPrimitives(),
      financialRecordId: this.financialRecordId,
      churchId: this.churchId,
      amount: this.amount,
      date: this.date,
      type: this.type,
      availabilityAccount: this.availabilityAccount,
      voucher: this.voucher,
      description: this.description,
      costCenter: this.costCenter,
      status: this.status,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
      source: this.source,
      createdBy: this.createdBy,
      reference: this.reference,
      recurringPaymentId: this.recurringPaymentId,
      recurringCompetence: this.recurringCompetence,
      bankingExternalReference: this.bankingExternalReference,
      clearedAt: this.clearedAt,
      reconciledAt: this.reconciledAt,
    }
  }

  private applyStatusSideEffects(
    newStatus: FinancialRecordStatus,
    previousStatus?: FinancialRecordStatus
  ) {
    const now = DateBR()

    if (
      newStatus === FinancialRecordStatus.CLEARED ||
      newStatus === FinancialRecordStatus.RECONCILED
    ) {
      this.clearedAt = this.clearedAt ?? now
    }

    if (
      newStatus === FinancialRecordStatus.RECONCILED &&
      previousStatus !== FinancialRecordStatus.RECONCILED
    ) {
      this.reconciledAt = now
    }
  }
}
