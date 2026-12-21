import { FinancialMonthValidator } from "@/ConsolidatedFinancial/applications"
import type { IFinancialYearRepository } from "@/ConsolidatedFinancial/domain"
import {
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

    const availabilityAccount = this.resolveAvailabilityAccount(
      args.availabilityAccount
    )
    const costCenter = this.resolveCostCenter(args.costCenter)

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

    await this.financialRecordRepository.upsert(financialRecord, transaction)

    if (args.recurringPaymentId && args.bankingExternalReference) {
      const recurring = await this.recurringPaymentsRepository?.one(
        { recurringPaymentId: args.recurringPaymentId },
        { transaction }
      )
      const currentPayment = recurring?.getCurrentPayment()
      if (
        recurring &&
        currentPayment?.externalReference === args.bankingExternalReference
      ) {
        recurring.closeCurrentPayment(args.bankingExternalReference)
        await this.recurringPaymentsRepository?.saveIfCurrentPaymentMatches(
          recurring,
          currentPayment,
          transaction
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

  private assertEquivalent(
    existing: FinanceRecord,
    args: FinancialRecordCreateQueue
  ): void {
    const financialConcept = args.financialConcept as any
    const costCenter = args.costCenter as any
    const availabilityAccount = args.availabilityAccount as any
    if (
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
