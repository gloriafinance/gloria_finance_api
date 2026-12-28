import type { IFinancialYearRepository } from "@/ConsolidatedFinancial/domain"
import {
  ACCOUNTS_RECEIVABLE_REFERENCE_TYPE,
  AvailabilityAccount,
  AvailabilityAccountNotFound,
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
import { UpdateFinancialRecord } from "@/Financial/applications/financeRecord/UpdateFinancialRecord"
import type { ApplyFinancialRecordEffects } from "@/Financial/applications/financeRecord/ApplyFinancialRecordEffects"
import type { IAvailabilityAccountRepository } from "@/FinanceConfig/domain"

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
    private readonly contributionRepository: IOnlineContributionsRepository,
    private readonly applyFinancialRecordEffects: ApplyFinancialRecordEffects
  ) {}

  async execute(
    params: {
      financialRecordId: string
      churchId: string
      createdBy: string
    },
    transaction?: DatabaseTransactionContext
  ) {
    return await this.executeWithOrigin(
      {
        ...params,
        origin: { type: "MANUAL" },
      },
      transaction
    )
  }

  async executeBankingTransferCancellation(
    params: {
      existing: FinanceRecord
      externalReference: string
      contributionId?: string
      churchId: string
      createdBy: string
    },
    transaction?: DatabaseTransactionContext
  ) {
    return await this.executeWithOrigin(
      {
        financialRecordId: params.existing.getFinancialRecordId(),
        churchId: params.churchId,
        createdBy: params.createdBy,
        origin: {
          type: "BANKING_PROVIDER",
          existing: params.existing,
          externalReference: params.externalReference,
          contributionId: params.contributionId,
        },
      },
      transaction
    )
  }

  private async executeWithOrigin(
    params: CancellationCommand,
    transaction?: DatabaseTransactionContext
  ): Promise<void> {
    const { financialRecordId, churchId, origin } = params

    this.logger.info(`Execute cancel financial record:`, {
      financialRecordId,
      churchId,
      origin: origin.type,
    })

    if (!transaction && origin.type === "MANUAL") {
      const existing = await this.financialRecordRepository.one({
        financialRecordId,
        churchId,
      })

      if (existing?.getStatus() === FinancialRecordStatus.RECONCILED) {
        this.logger.error(`Reconciled movement cannot be cancelled`, params)
        throw new ReconciledRecordCannotBeCancelled()
      }
    }

    const run = async (tx: DatabaseTransactionContext) =>
      this.executeCancellation(params, tx)

    if (transaction) {
      await run(transaction)
      return
    }

    const purchaseId = await DatabaseTransaction.run(run)

    if (purchaseId) {
      this.queueService.dispatch(QueueName.PurchasesEvent, {
        event: "delete",
        source: "financialRegistrationCancelled",
        data: { purchaseIds: [purchaseId] },
      })
    }

    this.logger.info(`Financial record reversed successfully`)
  }

  private async executeCancellation(
    params: CancellationCommand,
    transaction: DatabaseTransactionContext
  ): Promise<string | undefined> {
    const { financialRecordId, churchId, createdBy, origin } = params

    try {
      const financialRecord = await this.financialRecordRepository.one(
        {
          financialRecordId:
            origin.type === "BANKING_PROVIDER"
              ? origin.existing.getFinancialRecordId()
              : financialRecordId,
          churchId,
        },
        { transaction }
      )

      if (
        !financialRecord ||
        financialRecord.getChurchId() !== churchId ||
        financialRecord.getFinancialRecordId() !== financialRecordId
      ) {
        this.logger.error(`Movement not found`, {
          financialRecordId,
          churchId,
          origin: origin.type,
        })
        throw new FinancialMovementNotFound()
      }

      if (
        origin.type === "MANUAL" &&
        financialRecord.getStatus() === FinancialRecordStatus.RECONCILED
      ) {
        throw new ReconciledRecordCannotBeCancelled()
      }

      const alreadyCancelled =
        financialRecord.getStatus() === FinancialRecordStatus.VOID

      const purchaseId = alreadyCancelled
        ? undefined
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

      if (alreadyCancelled) {
        this.logger.info(`Financial record cancellation was already applied`, {
          financialRecordId,
          churchId,
        })
      }

      return purchaseId
    } catch (e) {
      this.logger.error(`Error reversing financial record:`, e as any)
      throw e
    }
  }

  private async cancelAccountingRecord(
    financialRecord: FinanceRecord,
    createdBy: string,
    transaction: DatabaseTransactionContext,
    origin: CancellationOrigin
  ): Promise<string | undefined> {
    const cancellationDate = this.cancellationDate()
    const recordDate = financialRecord.getDate()

    // A provider cancellation can arrive long after the fact. What has to stay
    // open is the month where the reversal is booked, not the original one.
    const validationDate =
      origin.type === "BANKING_PROVIDER" ? cancellationDate : recordDate

    await new FinancialMonthValidator(this.financialYearRepository).validate(
      {
        churchId: financialRecord.getChurchId(),
        month: validationDate.getUTCMonth() + 1,
        year: validationDate.getFullYear(),
      },
      transaction
    )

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
        await this.cancelRecord({
          financialRecord,
          createdBy,
          transaction,
          origin,
          cancellationDate,
        })
        return undefined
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
  ): Promise<string | undefined> {
    this.logger.info(`Canceling outgo record`)

    await this.cancelRecord({
      financialRecord,
      createdBy,
      transaction,
      origin,
      cancellationDate,
    })

    if (
      financialRecord.getFinancialConcept().getType() === ConceptType.PURCHASE
    ) {
      return financialRecord.getReference()?.entityId
    }

    return undefined
  }

  private async cancelRecord(params: {
    financialRecord: FinanceRecord
    createdBy: string
    transaction: DatabaseTransactionContext
    origin: CancellationOrigin
    cancellationDate: Date
  }): Promise<void> {
    const {
      financialRecord,
      createdBy,
      transaction,
      origin,
      cancellationDate,
    } = params

    const availabilityAccount = await this.availabilityAccountRepository.one(
      {
        availabilityAccountId: financialRecord.getAvailabilityAccountId(),
        churchId: financialRecord.getChurchId(),
      },
      { transaction }
    )

    if (
      !availabilityAccount ||
      availabilityAccount.getChurchId() !== financialRecord.getChurchId() ||
      availabilityAccount.getAvailabilityAccountId() !==
        financialRecord.getAvailabilityAccountId()
    ) {
      throw new AvailabilityAccountNotFound()
    }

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
      this.applyFinancialRecordEffects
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

    await this.applyFinancialRecordEffects.applyCancellation(
      financialRecord,
      availabilityAccount,
      cancellationDate,
      transaction
    )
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
