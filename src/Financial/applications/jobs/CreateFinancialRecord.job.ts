import { FinancialMonthValidator } from "@/ConsolidatedFinancial/applications"
import type { IFinancialYearRepository } from "@/ConsolidatedFinancial/domain"
import {
  DispatchUpdateAvailabilityAccountBalance,
  DispatchUpdateCostCenterMaster,
} from "@/Financial/applications"
import {
  AvailabilityAccount,
  ConceptType,
  CostCenter,
  FinanceRecord,
  FinancialRecordOperationConflict,
  FinancialConcept,
  type FinancialRecordCreateQueue,
  FinancialRecordStatus,
  TypeOperationMoney,
} from "@/Financial/domain"
import type { IFinancialRecordRepository } from "@/Financial/domain/interfaces"
import type { IRecurringPaymentsRepository } from "@/Financial/domain/interfaces/RecurringPaymentsRepository.interface.ts"
import type { IJob, IQueueService } from "@/package/queue/domain"
import { Logger } from "@/Shared/adapter"
import type { IStorageService } from "@/Shared/domain"

export class CreateFinancialRecordJob implements IJob {
  private logger = Logger(CreateFinancialRecordJob.name)

  constructor(
    private readonly financialYearRepository: IFinancialYearRepository,
    private readonly financialRecordRepository: IFinancialRecordRepository,
    private readonly store: IStorageService,
    private readonly queueService: IQueueService,
    private readonly recurringPaymentsRepository?: IRecurringPaymentsRepository
  ) {}

  async handle(args: FinancialRecordCreateQueue): Promise<void> {
    this.logger.info(`CreateFinancialRecord`, {
      ...args,
      jobName: CreateFinancialRecordJob.name,
    })

    // A recurring execution is booked in the competence it settles, which is the
    // period the caller already validated. Using the payment date here instead
    // would check a different month and could reject a payment that was approved,
    // or approve one booked into a closed period.
    const isPurchaseOperation = args.operationId?.startsWith("purchase:")
    const existingPurchaseRecord =
      isPurchaseOperation && args.financialRecordId
        ? await this.financialRecordRepository.one({
            financialRecordId: args.financialRecordId,
          })
        : undefined
    if (existingPurchaseRecord?.getStatus() === FinancialRecordStatus.VOID) {
      this.logger.info(
        `Skipping effects for a voided purchase financial record`,
        {
          financialRecordId: existingPurchaseRecord.getFinancialRecordId(),
        }
      )
      return
    }
    const accountingMonth = existingPurchaseRecord
      ? existingPurchaseRecord.getDate()
      : args.recurringCompetence
        ? new Date(`${args.recurringCompetence}-01T00:00:00.000Z`)
        : new Date(args.date)
    if (!existingPurchaseRecord) {
      await new FinancialMonthValidator(this.financialYearRepository).validate({
        churchId: args.churchId,
        month: accountingMonth.getUTCMonth() + 1,
        year: accountingMonth.getUTCFullYear(),
      })
    }

    if (typeof args.availabilityAccount === "object") {
      const aggregateId = args.availabilityAccount.aggregateId

      const availabilityAccount = AvailabilityAccount.fromPrimitives(
        args.availabilityAccount
      )
      availabilityAccount.assignId(aggregateId)

      args.availabilityAccount = availabilityAccount
    }

    if (args.costCenter && typeof args.costCenter === "object") {
      args.costCenter = CostCenter.fromPrimitives(args.costCenter)
    }

    const voucher = args.voucher

    let financialRecordPersisted = false

    try {
      const financialRecord = FinanceRecord.create({
        financialRecordId: args.financialRecordId,
        operationId: args.operationId,
        operationFingerprint: args.operationFingerprint,
        financialConcept: args.financialConcept,
        churchId: args.churchId,
        amount: args.amount,
        date: new Date(args.date),
        availabilityAccount: args.availabilityAccount,
        description: args.description,
        voucher,
        costCenter: args.costCenter,
        type: args.financialRecordType,
        status: args.status,
        source: args.source,
        createdBy: args.createdBy,
        reference: args.reference,
        recurringPaymentId: args.recurringPaymentId,
        recurringCompetence: args.recurringCompetence,
        bankingExternalReference: args.bankingExternalReference,
      })
      let persistedFinancialRecord = financialRecord
      if (isPurchaseOperation) {
        persistedFinancialRecord =
          await this.financialRecordRepository.persistIdempotently(
            financialRecord
          )
      } else {
        await this.financialRecordRepository.upsert(financialRecord)
      }
      financialRecordPersisted = true

      if (args.recurringPaymentId && args.bankingExternalReference) {
        const recurring = await this.recurringPaymentsRepository?.one({
          recurringPaymentId: args.recurringPaymentId,
        })
        const currentPayment = recurring?.getCurrentPayment()
        if (
          recurring &&
          currentPayment?.externalReference === args.bankingExternalReference
        ) {
          recurring.closeCurrentPayment(args.bankingExternalReference)
          await this.recurringPaymentsRepository?.saveIfCurrentPaymentMatches(
            recurring,
            currentPayment
          )
        }
      }

      this.logger.info(`CreateFinancialRecord committed`, {
        jobName: CreateFinancialRecordJob.name,
        churchId: args.churchId,
        financialRecordId: persistedFinancialRecord.getFinancialRecordId(),
      })

      const effectArgs = isPurchaseOperation
        ? this.purchaseEffectArgs(args, persistedFinancialRecord)
        : args
      const effectDate = isPurchaseOperation
        ? persistedFinancialRecord.getDate()
        : accountingMonth
      const period = {
        year: effectDate.getUTCFullYear(),
        month: effectDate.getUTCMonth() + 1,
      }
      await Promise.all([
        this.dispatchUpdateAvailabilityAccountBalance(
          effectArgs,
          persistedFinancialRecord.getFinancialRecordId(),
          period
        ),
        this.dispatchUpdateCostCenter(
          effectArgs,
          persistedFinancialRecord.getFinancialRecordId(),
          period
        ),
      ])
    } catch (e: any) {
      this.logger.error(`Error in create financial record process ${e.message}`)

      if (
        voucher &&
        !financialRecordPersisted &&
        !args.purchasePersisted &&
        !(e instanceof FinancialRecordOperationConflict)
      )
        await this.store.deleteFile(voucher)

      throw e
    }
  }

  private async dispatchUpdateCostCenter(
    args: FinancialRecordCreateQueue,
    financialRecordId: string,
    period: { year: number; month: number }
  ): Promise<void> {
    if (!args.costCenter) {
      return
    }

    if (!this.isRealizedStatus(args.status)) {
      return
    }

    const dispatcher = new DispatchUpdateCostCenterMaster(this.queueService)
    const request = {
      financialRecordId,
      churchId: args.churchId,
      amount: args.amount,
      costCenterId: args.costCenter!.getCostCenterId(),
      availabilityAccount: {
        availabilityAccountId:
          args.availabilityAccount.getAvailabilityAccountId(),
        accountName: args.availabilityAccount.getAccountName(),
        accountType: args.availabilityAccount.getType(),
        symbol: args.availabilityAccount.getSymbol(),
      },
      period,
    }

    if (this.isPurchaseOperation(args)) {
      await dispatcher.executeConfirmed(request)
    } else {
      dispatcher.execute(request)
    }
  }

  private async dispatchUpdateAvailabilityAccountBalance(
    args: FinancialRecordCreateQueue,
    financialRecordId: string,
    period: { year: number; month: number }
  ): Promise<void> {
    if (!args.availabilityAccount) {
      return
    }

    if (!this.isRealizedStatus(args.status)) {
      return
    }

    const financialConcept =
      typeof args.financialConcept === "object"
        ? FinancialConcept.fromPrimitives(args.financialConcept)
        : args.financialConcept

    const dispatcher = new DispatchUpdateAvailabilityAccountBalance(
      this.queueService
    )
    const request = {
      financialRecordId,
      churchId: args.churchId,
      availabilityAccount: args.availabilityAccount,
      amount: args.amount,
      concept: financialConcept.getName(),
      operationType:
        financialConcept.getType() === ConceptType.INCOME
          ? TypeOperationMoney.MONEY_IN
          : TypeOperationMoney.MONEY_OUT,
      createdAt: args.date,
      period,
    }

    if (this.isPurchaseOperation(args)) {
      await dispatcher.executeConfirmed(request)
    } else {
      dispatcher.execute(request)
    }
  }

  private isPurchaseOperation(args: FinancialRecordCreateQueue): boolean {
    return args.operationId?.startsWith("purchase:") ?? false
  }

  private purchaseEffectArgs(
    args: FinancialRecordCreateQueue,
    financialRecord: FinanceRecord
  ): FinancialRecordCreateQueue {
    const storedAvailabilityAccount = financialRecord.getAvailabilityAccount()
    const availabilityAccount = AvailabilityAccount.fromPrimitives({
      ...args.availabilityAccount.toPrimitives(),
      ...storedAvailabilityAccount,
    })
    availabilityAccount.assignId(args.availabilityAccount.getId())

    const storedCostCenter = financialRecord.getCostCenter()
    const costCenter = storedCostCenter
      ? CostCenter.fromPrimitives({
          ...args.costCenter?.toPrimitives(),
          ...storedCostCenter,
          churchId: args.churchId,
        })
      : undefined

    return {
      ...args,
      amount: financialRecord.getAmount(),
      date: financialRecord.getDate(),
      status: financialRecord.getStatus(),
      financialConcept: financialRecord.getFinancialConcept(),
      availabilityAccount,
      costCenter,
    }
  }

  private isRealizedStatus(status: FinancialRecordStatus): boolean {
    return (
      status === FinancialRecordStatus.CLEARED ||
      status === FinancialRecordStatus.RECONCILED
    )
  }
}
