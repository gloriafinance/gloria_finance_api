import { FinancialMonthValidator } from "@/ConsolidatedFinancial/applications"
import type { IFinancialYearRepository } from "@/ConsolidatedFinancial/domain"
import {
  AccountType,
  AvailabilityAccount,
  CostCenter,
  FinanceRecord,
  FinancialRecordOperationConflict,
  type FinancialRecordCreateQueue,
} from "@/Financial/domain"
import type {
  IFinancialRecordRepository,
  IRecurringPaymentsRepository,
} from "@/Financial/domain/interfaces"
import type { DatabaseTransactionContext } from "@/Shared/adapter"
import { DatabaseTransaction } from "@/Shared/adapter"
import { Logger } from "@/Shared/adapter"
import { GenericException } from "@/Shared/domain"
import { RecurringPaymentException } from "@/Financial/domain/exceptions/RecurringPayment.exception"
import { recurringPaymentExternalReference } from "@/Financial/domain/RecurringPaymentReference"
import { assertCompetence } from "../recurringPayments/RecurringPaymentCompetence"
import { ApplyFinancialRecordEffects } from "./ApplyFinancialRecordEffects"

export class CreateFinancialRecord {
  private logger = Logger(CreateFinancialRecord.name)

  constructor(
    private readonly financialYearRepository: IFinancialYearRepository,
    private readonly financialRecordRepository: IFinancialRecordRepository,
    private readonly applyFinancialRecordEffects: ApplyFinancialRecordEffects,
    private readonly recurringPaymentsRepository?: IRecurringPaymentsRepository
  ) {}

  async execute(
    args: FinancialRecordCreateQueue,
    transaction?: DatabaseTransactionContext
  ): Promise<FinanceRecord> {
    const run = async (tx: DatabaseTransactionContext) =>
      this.executeInTransaction(args, tx)

    if (transaction) return run(transaction)

    try {
      return await DatabaseTransaction.run(run)
    } catch (error) {
      if (!args.financialRecordId || !isFinancialRecordIdDuplicate(error)) {
        throw error
      }

      const winner = await this.financialRecordRepository.one({
        financialRecordId: args.financialRecordId,
      })
      if (!winner) throw error

      this.assertEquivalent(winner, args)
      return winner
    }
  }

  private async executeInTransaction(
    args: FinancialRecordCreateQueue,
    transaction: DatabaseTransactionContext
  ): Promise<FinanceRecord> {
    if (args.financialRecordId) {
      const existing = await this.financialRecordRepository.one(
        { financialRecordId: args.financialRecordId },
        { transaction }
      )

      if (existing) {
        this.assertEquivalent(existing, args)
        this.logger.info(`Financial record already exists`, {
          financialRecordId: args.financialRecordId,
          churchId: args.churchId,
        })
        return existing
      }
    }

    if (typeof args.churchId !== "string" || !args.churchId) {
      throw new GenericException("Financial record ownership mismatch")
    }
    const availabilityAccount = this.resolveAvailabilityAccount(
      args.availabilityAccount
    )
    const costCenter = this.resolveCostCenter(args.costCenter)
    if (
      !availabilityAccount ||
      availabilityAccount.getChurchId() !== args.churchId ||
      typeof availabilityAccount.getAvailabilityAccountId() !== "string" ||
      !availabilityAccount.getAvailabilityAccountId() ||
      (costCenter &&
        (costCenter.getChurchId() !== args.churchId ||
          typeof costCenter.getCostCenterId() !== "string" ||
          !costCenter.getCostCenterId()))
    ) {
      throw new GenericException("Financial record ownership mismatch")
    }
    const recurringOperation = await this.resolveRecurringOperation(
      args,
      availabilityAccount,
      transaction
    )

    const accountingMonth = args.recurringCompetence
      ? new Date(`${args.recurringCompetence}-01T00:00:00.000Z`)
      : new Date(args.date)

    await new FinancialMonthValidator(this.financialYearRepository).validate(
      {
        churchId: args.churchId,
        month: accountingMonth.getUTCMonth() + 1,
        year: accountingMonth.getUTCFullYear(),
      },
      transaction
    )

    const financialRecord = FinanceRecord.create({
      financialRecordId: args.financialRecordId,
      financialConcept: args.financialConcept,
      churchId: args.churchId,
      amount: args.amount,
      date: new Date(args.date),
      availabilityAccount,
      description: args.description,
      voucher: args.voucher,
      costCenter,
      type: args.financialRecordType,
      status: args.status,
      source: args.source,
      createdBy: args.createdBy,
      reference: args.reference,
      recurringPaymentId: args.recurringPaymentId,
      recurringCompetence: args.recurringCompetence,
      bankingExternalReference: args.bankingExternalReference,
    })

    const concept = financialRecord.getFinancialConcept()
    if (
      !concept ||
      concept.getChurchId() !== args.churchId ||
      typeof concept.getFinancialConceptId() !== "string" ||
      !concept.getFinancialConceptId()
    ) {
      throw new GenericException("Financial record ownership mismatch")
    }

    await this.financialRecordRepository.upsert(financialRecord, transaction)

    if (recurringOperation) {
      const { recurring, payment, repository } = recurringOperation
      recurring.closeCurrentPayment(payment.externalReference)
      if (
        !(await repository.saveIfCurrentPaymentMatches(
          recurring,
          payment,
          transaction
        ))
      ) {
        throw new RecurringPaymentException(
          "RECURRING_PAYMENT_BANKING_REFERENCE_MISMATCH"
        )
      }
    }

    await this.applyFinancialRecordEffects.applyRealization(
      financialRecord,
      availabilityAccount,
      transaction
    )

    this.logger.info(`CreateFinancialRecord committed`, {
      churchId: args.churchId,
      financialRecordId: financialRecord.getFinancialRecordId(),
    })

    return financialRecord
  }

  private async resolveRecurringOperation(
    args: FinancialRecordCreateQueue,
    account: AvailabilityAccount,
    transaction: DatabaseTransactionContext
  ) {
    const {
      recurringPaymentId,
      recurringCompetence,
      reference,
      bankingExternalReference,
      churchId,
    } = args
    if (
      recurringPaymentId === undefined &&
      recurringCompetence === undefined &&
      reference?.type !== "RECURRING_PAYMENT"
    )
      return undefined

    if (
      typeof recurringPaymentId !== "string" ||
      !recurringPaymentId ||
      typeof recurringCompetence !== "string" ||
      reference?.type !== "RECURRING_PAYMENT" ||
      reference.entityId !== recurringPaymentId ||
      !this.recurringPaymentsRepository
    ) {
      throw new RecurringPaymentException("RECURRING_PAYMENT_INVALID")
    }
    assertCompetence(recurringCompetence)
    const recurring = await this.recurringPaymentsRepository.one(
      { recurringPaymentId, churchId },
      { transaction }
    )
    if (
      !recurring ||
      recurring.getChurchId() !== churchId ||
      recurring.getRecurringPaymentId() !== recurringPaymentId
    ) {
      throw new RecurringPaymentException("RECURRING_PAYMENT_NOT_FOUND")
    }
    if (bankingExternalReference === undefined) return undefined

    const payment = recurring.getCurrentPayment()
    if (
      !payment ||
      bankingExternalReference !==
        recurringPaymentExternalReference(
          recurringPaymentId,
          recurringCompetence
        ) ||
      payment.externalReference !== bankingExternalReference ||
      payment.competence !== recurringCompetence ||
      payment.availabilityAccountId !== account.getAvailabilityAccountId() ||
      account.getType() !== AccountType.BANK ||
      typeof payment.bankId !== "string" ||
      !payment.bankId ||
      payment.bankId !== account.getSource()?.bankId
    ) {
      throw new RecurringPaymentException(
        "RECURRING_PAYMENT_BANKING_REFERENCE_MISMATCH"
      )
    }
    return { recurring, payment, repository: this.recurringPaymentsRepository }
  }

  private assertEquivalent(
    existing: FinanceRecord,
    args: FinancialRecordCreateQueue
  ): void {
    const financialConcept = args.financialConcept as any
    const costCenter = args.costCenter as any
    const availabilityAccount = args.availabilityAccount as any
    if (
      existing.getFinancialRecordId() !== args.financialRecordId ||
      !existing.matchesRequest({
        churchId: args.churchId,
        amount: args.amount,
        date: new Date(args.date),
        type: args.financialRecordType,
        financialConceptId:
          financialConcept?.getFinancialConceptId?.() ??
          financialConcept?.financialConceptId,
        availabilityAccountId:
          availabilityAccount?.getAvailabilityAccountId?.() ??
          availabilityAccount?.availabilityAccountId,
        costCenterId:
          costCenter?.getCostCenterId?.() ?? costCenter?.costCenterId,
        reference: args.reference,
        recurringPaymentId: args.recurringPaymentId,
        recurringCompetence: args.recurringCompetence,
        bankingExternalReference: args.bankingExternalReference,
      })
    ) {
      throw new FinancialRecordOperationConflict()
    }
  }

  private resolveAvailabilityAccount(value: any): AvailabilityAccount {
    if (!value) {
      return value
    }

    if (value instanceof AvailabilityAccount) {
      return value
    }

    const aggregateId = value.aggregateId ?? value.id
    const availabilityAccount = AvailabilityAccount.fromPrimitives(value)
    if (aggregateId !== undefined) {
      availabilityAccount.assignId(String(aggregateId))
    }

    return availabilityAccount
  }

  private resolveCostCenter(value: any): CostCenter | undefined {
    if (!value) {
      return undefined
    }

    return value instanceof CostCenter
      ? value
      : CostCenter.fromPrimitives(value)
  }
}

function isFinancialRecordIdDuplicate(error: unknown): boolean {
  if (!error || typeof error !== "object") return false
  const candidate = error as {
    code?: unknown
    index?: unknown
    keyPattern?: unknown
  }
  if (candidate.code !== 11000) return false
  if (candidate.index === "idx_financialRecordId") return true
  return (
    candidate.keyPattern !== null &&
    typeof candidate.keyPattern === "object" &&
    Object.keys(candidate.keyPattern).length === 1 &&
    Object.prototype.hasOwnProperty.call(
      candidate.keyPattern,
      "financialRecordId"
    )
  )
}
