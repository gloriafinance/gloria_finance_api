import type { IFinancialYearRepository } from "@/ConsolidatedFinancial/domain"
import {
  AvailabilityAccount,
  ConceptType,
  type CreateFinanceRecord,
  FinanceRecord,
  FinancialMovementNotFound,
  FinancialRecordSource,
  FinancialRecordStatus,
  FinancialRecordType,
  ReconciledRecordCannotBeCancelled,
  TypeOperationMoney,
} from "@/Financial/domain"
import { Logger } from "@/Shared/adapter"
import {
  DatabaseTransaction,
  type DatabaseTransactionContext,
} from "@/Shared/adapter/DatabaseTransaction.adapter"
import { DateBR } from "@/Shared/helpers"
import type { IFinancialRecordRepository } from "@/Financial/domain/interfaces"
import { GenericException } from "@/Shared/domain"
import { type IQueueService, QueueName } from "@/package/queue/domain"
import { FinancialMonthValidator } from "@/ConsolidatedFinancial/applications"
import { DispatchUpdateAvailabilityAccountBalance } from "@/Financial/applications/dispatchers/DispatchUpdateAvailabilityAccountBalance"
import { DispatchUpdateCostCenterMaster } from "@/Financial/applications/dispatchers/DispatchUpdateCostCenterMaster"
import { UpdateFinancialRecord } from "@/Financial/applications/financeRecord/UpdateFinancialRecord"
import type { IAvailabilityAccountRepository } from "@/FinanceConfig/domain"

type CancellationSideEffects = {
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
    private readonly queueService: IQueueService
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

          if (
            origin.type === "BANKING_PROVIDER" &&
            financialRecord.getStatus() === FinancialRecordStatus.VOID
          ) {
            return null
          }

          const date = financialRecord.getDate()

          await new FinancialMonthValidator(
            this.financialYearRepository
          ).validate({
            churchId: financialRecord.getChurchId(),
            month: date.getUTCMonth() + 1,
            year: date.getFullYear(),
          })

          switch (financialRecord.getType()) {
            case FinancialRecordType.OUTGO:
              return await this.cancelOutgoRecord(
                financialRecord,
                createdBy,
                transaction,
                origin
              )
            case FinancialRecordType.INCOME:
              if (origin.type === "BANKING_PROVIDER") {
                throw new GenericException(
                  "A banking transfer cancellation must target an outgo record"
                )
              }
              return await this.cancelRecord({
                financialRecord,
                createdBy,
                transaction,
                origin,
              })
            default:
              this.logger.error(
                `Unsupported FinancialRecordType for cancellation: ${financialRecord.getType()}`,
                { financialRecordId, type: financialRecord.getType() }
              )
              throw new GenericException(
                `Cannot cancel financial record of type ${financialRecord.getType()}`
              )
          }
        }
      )

      if (!cancellationSideEffects) {
        this.logger.info(`Banking transfer cancellation was already applied`, {
          financialRecordId,
          churchId,
        })
        return
      }

      this.dispatchCancellationSideEffects(cancellationSideEffects)
      this.logger.info(`Financial record reversed successfully`)
    } catch (e) {
      this.logger.error(`Error reversing financial record:`, e as any)
      if (e instanceof GenericException) {
        throw e
      }

      throw e
    }
  }

  private dispatchCancellationSideEffects(
    sideEffects: CancellationSideEffects
  ) {
    new DispatchUpdateAvailabilityAccountBalance(this.queueService).execute({
      availabilityAccount: sideEffects.availabilityAccount,
      amount: sideEffects.amount,
      concept: sideEffects.concept,
      operationType: sideEffects.operationType,
      createdAt: sideEffects.createdAt,
    })

    if (sideEffects.costCenterId && sideEffects.costCenterAvailabilityAccount) {
      new DispatchUpdateCostCenterMaster(this.queueService).execute({
        churchId: sideEffects.availabilityAccount.getChurchId(),
        amount: sideEffects.amount,
        costCenterId: sideEffects.costCenterId,
        operation: "subtract",
        availabilityAccount: sideEffects.costCenterAvailabilityAccount,
      })
    }

    if (sideEffects.purchaseId) {
      this.queueService.dispatch(QueueName.PurchasesEvent, {
        event: "delete",
        source: "financialRegistrationCancelled",
        data: { purchaseIds: [sideEffects.purchaseId] },
      })
    }
  }

  private async cancelOutgoRecord(
    financialRecord: FinanceRecord,
    createdBy: string,
    transaction: DatabaseTransactionContext,
    origin: CancellationOrigin
  ): Promise<CancellationSideEffects | null> {
    this.logger.info(`Canceling outgo record`)

    const sideEffects = await this.cancelRecord({
      financialRecord,
      createdBy,
      transaction,
      origin,
    })

    if (!sideEffects) return null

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
  }): Promise<CancellationSideEffects> {
    const { financialRecord, createdBy, transaction, origin } = params

    const availabilityAccount = (await this.availabilityAccountRepository.one(
      {
        availabilityAccountId: financialRecord.getAvailabilityAccountId(),
      },
      { transaction }
    ))!

    const cancellationDate = DateBR()
    cancellationDate.setUTCHours(0, 0, 0, 0)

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
