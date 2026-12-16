import type { IFinancialYearRepository } from "@/ConsolidatedFinancial/domain"
import {
  ACCOUNTS_RECEIVABLE_REFERENCE_TYPE,
  AvailabilityAccount,
  ConceptType,
  type CreateFinanceRecord,
  ContributionNotFound,
  FinanceRecord,
  FinancialMovementNotFound,
  FinancialRecordSource,
  FinancialRecordStatus,
  FinancialRecordType,
  IncomeRefundRequiresAccountReceivableReversal,
  ReconciledRecordCannotBeCancelled,
  TypeOperationMoney,
} from "@/Financial/domain"
import { Logger } from "@/Shared/adapter"
import {
  DatabaseTransaction,
  type DatabaseTransactionContext,
} from "@/Shared/adapter/DatabaseTransaction.adapter"
import { DateBR } from "@/Shared/helpers"
import type {
  IFinancialRecordRepository,
  IOnlineContributionsRepository,
} from "@/Financial/domain/interfaces"
import { GenericException } from "@/Shared/domain"
import { type IQueueService, QueueName } from "@/package/queue/domain"
import { FinancialMonthValidator } from "@/ConsolidatedFinancial/applications"
import { DispatchUpdateAvailabilityAccountBalance } from "@/Financial/applications/dispatchers/DispatchUpdateAvailabilityAccountBalance"
import { DispatchUpdateCostCenterMaster } from "@/Financial/applications/dispatchers/DispatchUpdateCostCenterMaster"
import { UpdateFinancialRecord } from "@/Financial/applications/financeRecord/UpdateFinancialRecord"
import type { IAvailabilityAccountRepository } from "@/FinanceConfig/domain"

type CancellationSideEffects = {
  financialRecordId: string
  availabilityAccount: AvailabilityAccount
  amount: number
  concept: string
  operationType: TypeOperationMoney
  createdAt: Date
  purchaseId?: string
  costCenterId?: string
  costCenterAvailabilityAccount?: ReturnType<
    FinanceRecord["getAvailabilityAccount"]
  >
}

type CancellationOrigin =
  | { type: "MANUAL" }
  | {
      type: "BANKING_PROVIDER"
      existing: FinanceRecord
      externalReference: string
      contributionId?: string
    }

type CancellationCommand = {
  financialRecordId: string
  churchId: string
  createdBy: string
  origin: CancellationOrigin
}

/**
 * Este caso de uso se encarga de anular un registro financiero.
 * Si el registro es de tipo DESCARGO o INGRESO, se procede a revertirlo.
 */
export class CancelFinancialRecord {
  private logger = Logger(CancelFinancialRecord.name)

  constructor(
    private readonly financialYearRepository: IFinancialYearRepository,
    private readonly financialRecordRepository: IFinancialRecordRepository,
    private readonly availabilityAccountRepository: IAvailabilityAccountRepository,
    private readonly queueService: IQueueService,
    private readonly contributionRepository: IOnlineContributionsRepository
  ) {}

  async execute(params: {
    financialRecordId: string
    churchId: string
    createdBy: string
  }) {
    return await this.executeCancellation({
      ...params,
      origin: { type: "MANUAL" },
    })
  }

  async executeBankingTransferCancellation(params: {
    existing: FinanceRecord
    externalReference: string
    contributionId?: string
    churchId: string
    createdBy: string
  }) {
    return await this.executeCancellation({
      financialRecordId: params.existing.getFinancialRecordId(),
      churchId: params.churchId,
      createdBy: params.createdBy,
      origin: {
        type: "BANKING_PROVIDER",
        existing: params.existing,
        externalReference: params.externalReference,
        contributionId: params.contributionId,
      },
    })
  }

  private async executeCancellation(params: CancellationCommand) {
    const { financialRecordId, churchId, createdBy, origin } = params
    this.logger.info(`Execute cancel financial record:`, {
      financialRecordId,
      churchId,
      origin: origin.type,
    })

    // Manual cancellation is rejected when the stored movement has already been
    // reconciled. A confirmed provider cancellation has its own explicit path.
    const existing =
      origin.type === "MANUAL"
        ? await this.financialRecordRepository.one({
            financialRecordId,
            churchId,
          })
        : origin.existing

    if (
      origin.type === "MANUAL" &&
      existing?.getStatus() === FinancialRecordStatus.RECONCILED
    ) {
      this.logger.error(`Reconciled movement cannot be cancelled`, params)
      throw new ReconciledRecordCannotBeCancelled()
    }

    try {
      const cancellationSideEffects = await DatabaseTransaction.run(
        async (transaction) => {
          const financialRecord = await this.financialRecordRepository.one(
            {
              financialRecordId: existing
                ? existing.getFinancialRecordId()
                : financialRecordId,
              churchId,
            },
            { transaction }
          )

          if (!financialRecord) {
            this.logger.error(`Movement not found`, {
              financialRecordId,
              churchId,
              origin: origin.type,
            })
            throw new FinancialMovementNotFound()
          }

          const alreadyCancelled =
            origin.type === "BANKING_PROVIDER" &&
            financialRecord.getStatus() === FinancialRecordStatus.VOID

          const sideEffects = alreadyCancelled
            ? null
            : await this.cancelAccountingRecord(
                financialRecord,
                createdBy,
                transaction,
                origin
              )

          // The contribution row and the income record describe the same
          // received payment, so the refund commits with the reversal.
          if (origin.type === "BANKING_PROVIDER" && origin.contributionId) {
            await this.refundContribution(origin.contributionId, transaction)
          }

          return sideEffects
        }
      )

      if (!cancellationSideEffects) {
        this.logger.info(`Banking transfer cancellation was already applied`, {
          financialRecordId,
          churchId,
        })
        return
      }

      await this.dispatchCancellationSideEffects(cancellationSideEffects)
      this.logger.info(`Financial record reversed successfully`)
    } catch (e) {
      this.logger.error(`Error reversing financial record:`, e as any)
      if (e instanceof GenericException) {
        throw e
      }

      throw e
    }
  }

  private async dispatchCancellationSideEffects(
    sideEffects: CancellationSideEffects
  ): Promise<void> {
    const dispatches = [
      new DispatchUpdateAvailabilityAccountBalance(this.queueService).execute({
        financialRecordId: `${sideEffects.financialRecordId}:reversal`,
        churchId: sideEffects.availabilityAccount.getChurchId(),
        availabilityAccount: sideEffects.availabilityAccount,
        amount: sideEffects.amount,
        concept: sideEffects.concept,
        operationType: sideEffects.operationType,
        createdAt: sideEffects.createdAt,
        period: {
          year: sideEffects.createdAt.getUTCFullYear(),
          month: sideEffects.createdAt.getUTCMonth() + 1,
        },
      }),
    ]

    if (sideEffects.costCenterId && sideEffects.costCenterAvailabilityAccount) {
      dispatches.push(
        new DispatchUpdateCostCenterMaster(this.queueService).execute({
          financialRecordId: `${sideEffects.financialRecordId}:reversal`,
          churchId: sideEffects.availabilityAccount.getChurchId(),
          amount: sideEffects.amount,
          costCenterId: sideEffects.costCenterId,
          operation: "subtract",
          availabilityAccount: sideEffects.costCenterAvailabilityAccount,
          period: {
            year: sideEffects.createdAt.getUTCFullYear(),
            month: sideEffects.createdAt.getUTCMonth() + 1,
          },
        })
      )
    }

    if (sideEffects.purchaseId) {
      dispatches.push(
        this.queueService.dispatchConfirmed(QueueName.PurchasesEvent, {
          event: "delete",
          source: "financialRegistrationCancelled",
          data: { purchaseIds: [sideEffects.purchaseId] },
        })
      )
    }

    await Promise.all(dispatches)
  }

  private async cancelAccountingRecord(
    financialRecord: FinanceRecord,
    createdBy: string,
    transaction: DatabaseTransactionContext,
    origin: CancellationOrigin
  ): Promise<CancellationSideEffects> {
    const cancellationDate = this.cancellationDate()
    const recordDate = financialRecord.getDate()

    // A provider cancellation can arrive long after the fact. What has to stay
    // open is the month where the reversal is booked, not the original one.
    const validationDate =
      origin.type === "BANKING_PROVIDER" ? cancellationDate : recordDate

    await new FinancialMonthValidator(this.financialYearRepository).validate({
      churchId: financialRecord.getChurchId(),
      month: validationDate.getUTCMonth() + 1,
      year: validationDate.getFullYear(),
    })

    switch (financialRecord.getType()) {
      case FinancialRecordType.OUTGO:
        return await this.cancelOutgoRecord(
          financialRecord,
          createdBy,
          transaction,
          origin,
          cancellationDate
        )
      case FinancialRecordType.INCOME:
        if (
          origin.type === "BANKING_PROVIDER" &&
          financialRecord.getReference()?.type ===
            ACCOUNTS_RECEIVABLE_REFERENCE_TYPE
        ) {
          this.logger.error(
            `Banking refund of an account receivable income is not supported`,
            { financialRecordId: financialRecord.getFinancialRecordId() }
          )
          throw new IncomeRefundRequiresAccountReceivableReversal()
        }
        return await this.cancelRecord({
          financialRecord,
          createdBy,
          transaction,
          origin,
          cancellationDate,
        })
      default:
        this.logger.error(
          `Unsupported FinancialRecordType for cancellation: ${financialRecord.getType()}`,
          {
            financialRecordId: financialRecord.getFinancialRecordId(),
            type: financialRecord.getType(),
          }
        )
        throw new GenericException(
          `Cannot cancel financial record of type ${financialRecord.getType()}`
        )
    }
  }

  private async refundContribution(
    contributionId: string,
    transaction: DatabaseTransactionContext
  ) {
    const contribution = await this.contributionRepository.one(
      { contributionId },
      { transaction }
    )

    if (!contribution) {
      this.logger.error(`Contribution tied to the cancelled income not found`, {
        contributionId,
      })
      throw new ContributionNotFound()
    }

    contribution.refund()
    await this.contributionRepository.upsert(contribution, transaction)
  }

  private cancellationDate(): Date {
    const cancellationDate = DateBR()
    cancellationDate.setUTCHours(0, 0, 0, 0)
    return cancellationDate
  }

  private async cancelOutgoRecord(
    financialRecord: FinanceRecord,
    createdBy: string,
    transaction: DatabaseTransactionContext,
    origin: CancellationOrigin,
    cancellationDate: Date
  ): Promise<CancellationSideEffects> {
    this.logger.info(`Canceling outgo record`)

    const sideEffects = await this.cancelRecord({
      financialRecord,
      createdBy,
      transaction,
      origin,
      cancellationDate,
    })

    const costCenterId = financialRecord.getCostCenterId()

    if (costCenterId) {
      sideEffects.costCenterId = costCenterId
      sideEffects.costCenterAvailabilityAccount =
        financialRecord.getAvailabilityAccount()
    }

    if (
      financialRecord.getFinancialConcept().getType() === ConceptType.PURCHASE
    ) {
      sideEffects.purchaseId = financialRecord.getReference()!.entityId
    }

    return sideEffects
  }

  private async cancelRecord(params: {
    financialRecord: FinanceRecord
    createdBy: string
    transaction: DatabaseTransactionContext
    origin: CancellationOrigin
    cancellationDate: Date
  }): Promise<CancellationSideEffects> {
    const {
      financialRecord,
      createdBy,
      transaction,
      origin,
      cancellationDate,
    } = params

    const availabilityAccount = (await this.availabilityAccountRepository.one(
      {
        availabilityAccountId: financialRecord.getAvailabilityAccountId(),
      },
      { transaction }
    ))!

    await this.financeRecordReversal({
      availabilityAccount,
      financeRecordReversal: {
        financialConcept: financialRecord.getFinancialConcept(),
        churchId: financialRecord.getChurchId(),
        amount: financialRecord.getAmount(),
        date: cancellationDate,
        availabilityAccount,
        description:
          "Reversão do movimento " + financialRecord.getFinancialRecordId(),
        type: FinancialRecordType.REVERSAL,
        status: FinancialRecordStatus.VOID,
        source:
          origin.type === "BANKING_PROVIDER"
            ? FinancialRecordSource.AUTO
            : FinancialRecordSource.MANUAL,
        createdBy,
      },
      transaction,
    })

    const updateFinancialRecord = new UpdateFinancialRecord(
      this.financialYearRepository,
      this.financialRecordRepository,
      this.availabilityAccountRepository,
      this.queueService
    )
    if (origin.type === "BANKING_PROVIDER") {
      await updateFinancialRecord.executeBankingTransferCancellation(
        financialRecord,
        origin.externalReference,
        transaction
      )
    } else {
      await updateFinancialRecord.execute(
        {
          financialRecord: {
            ...financialRecord.toPrimitives(),
            id: financialRecord.getId(),
          },
          status: FinancialRecordStatus.VOID,
        },
        {
          validateFinancialMonth: false,
        },
        transaction
      )
    }

    return {
      financialRecordId: financialRecord.getFinancialRecordId(),
      availabilityAccount,
      amount: Math.abs(financialRecord.getAmount()),
      concept: `Reversão do movimento ${financialRecord.getFinancialRecordId()}`,
      operationType:
        financialRecord.getFinancialConcept().getType() === ConceptType.INCOME
          ? TypeOperationMoney.MONEY_OUT
          : TypeOperationMoney.MONEY_IN,
      createdAt: cancellationDate,
    }
  }

  private async financeRecordReversal(params: {
    availabilityAccount: AvailabilityAccount
    financeRecordReversal: CreateFinanceRecord
    transaction: DatabaseTransactionContext
  }) {
    this.logger.info(`Reversing financial record`, params)
    const { financeRecordReversal, transaction } = params

    const financialRecordReversalAggregate = FinanceRecord.create(
      financeRecordReversal
    )
    await this.financialRecordRepository.upsert(
      financialRecordReversalAggregate,
      transaction
    )
  }
}
