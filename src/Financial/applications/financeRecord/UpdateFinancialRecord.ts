import type { IFinancialYearRepository } from "@/ConsolidatedFinancial/domain"
import type { IFinancialRecordRepository } from "@/Financial/domain/interfaces"
import type { IAvailabilityAccountRepository } from "@/FinanceConfig/domain"
import type { DatabaseTransactionContext } from "@/Shared/adapter"
import { DatabaseTransaction, Logger } from "@/Shared/adapter"
import {
  FinanceRecord,
  FinancialMovementNotFound,
  AvailabilityAccountNotFound,
  FinancialRecordStatus,
  ReconciledRecordCannotBeCancelled,
} from "@/Financial/domain"
import { FinancialMonthValidator } from "@/ConsolidatedFinancial/applications"
import type { UpdateStatusFinancialRecordQueue } from "@/Financial/applications"
import { ApplyFinancialRecordEffects } from "./ApplyFinancialRecordEffects"

export type UpdateFinancialRecordOptions = {
  validateFinancialMonth?: boolean
}

export class UpdateFinancialRecord {
  private logger = Logger(UpdateFinancialRecord.name)

  constructor(
    private readonly financialYearRepository: IFinancialYearRepository,
    private readonly financialRecordRepository: IFinancialRecordRepository,
    private readonly availabilityAccountRepository: IAvailabilityAccountRepository,
    private readonly applyFinancialRecordEffects: ApplyFinancialRecordEffects
  ) {}

  async executeBankingTransferCancellation(
    financialRecord: FinanceRecord,
    externalReference: string,
    transaction: DatabaseTransactionContext
  ): Promise<void> {
    financialRecord.voidAfterBankingCancellation(externalReference)
    financialRecord.update()
    await this.financialRecordRepository.upsert(financialRecord, transaction)
  }

  async execute(
    args: UpdateStatusFinancialRecordQueue,
    options?: UpdateFinancialRecordOptions,
    transaction?: DatabaseTransactionContext
  ): Promise<void> {
    const run = async (tx: DatabaseTransactionContext) =>
      this.executeInTransaction(args, options, tx)

    return transaction ? run(transaction) : DatabaseTransaction.run(run)
  }

  private async executeInTransaction(
    args: UpdateStatusFinancialRecordQueue,
    options: UpdateFinancialRecordOptions | undefined,
    transaction: DatabaseTransactionContext
  ): Promise<void> {
    this.logger.info(`UpdateFinancialRecord execute`, {
      ...args,
      churchId: args.financialRecord?.churchId,
      financialRecordId: args.financialRecord?.financialRecordId,
    })

    const incomingRecord = FinanceRecord.fromPrimitives(args.financialRecord)
    if (args.financialRecord.id) {
      incomingRecord.assignId(String(args.financialRecord.id))
    }

    const persistedRecord = await this.financialRecordRepository.one(
      {
        financialRecordId: incomingRecord.getFinancialRecordId(),
        churchId: incomingRecord.getChurchId(),
      },
      { transaction }
    )

    if (
      !persistedRecord ||
      persistedRecord.getChurchId() !== incomingRecord.getChurchId() ||
      persistedRecord.getFinancialRecordId() !==
        incomingRecord.getFinancialRecordId()
    ) {
      throw new FinancialMovementNotFound()
    }
    const financialRecord = persistedRecord
    const previousStatus = financialRecord.getStatus()

    if (previousStatus === args.status) {
      this.logger.info(`Financial record already in target status`, {
        churchId: financialRecord.getChurchId(),
        financialRecordId: financialRecord.getFinancialRecordId(),
        status: args.status,
      })
      return
    }

    if (options?.validateFinancialMonth !== false) {
      const date = new Date(financialRecord.getDate())

      await new FinancialMonthValidator(this.financialYearRepository).validate(
        {
          churchId: financialRecord.getChurchId(),
          month: date.getUTCMonth() + 1,
          year: date.getFullYear(),
        },
        transaction
      )
    }

    // Ordinary status updates cannot void a reconciled record. Confirmed
    // banking cancellations use the separate identity-checked transition above.
    if (
      previousStatus === FinancialRecordStatus.RECONCILED &&
      args.status === FinancialRecordStatus.VOID
    ) {
      throw new ReconciledRecordCannotBeCancelled()
    }

    financialRecord.setStatus(args.status)
    financialRecord.update()

    await this.financialRecordRepository.upsert(financialRecord, transaction)

    this.logger.info(`UpdateFinancialRecord committed`, {
      churchId: financialRecord.getChurchId(),
      financialRecordId: financialRecord.getFinancialRecordId(),
      status: financialRecord.getStatus(),
    })

    await this.applyRealizationSideEffects(
      financialRecord,
      previousStatus,
      transaction
    )
  }

  private async applyRealizationSideEffects(
    financialRecord: FinanceRecord,
    previousStatus: FinancialRecordStatus | undefined,
    transaction: DatabaseTransactionContext
  ): Promise<void> {
    if (!this.isRealizedStatus(financialRecord.getStatus())) {
      return
    }

    if (this.isRealizedStatus(previousStatus)) {
      return
    }

    const availabilityAccountSnapshot = financialRecord.getAvailabilityAccount()
    const availabilityAccount = await this.availabilityAccountRepository.one(
      {
        availabilityAccountId:
          availabilityAccountSnapshot.availabilityAccountId,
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
    await this.applyFinancialRecordEffects.applyRealization(
      financialRecord,
      availabilityAccount,
      transaction
    )
  }

  private isRealizedStatus(
    status?: FinancialRecordStatus
  ): status is FinancialRecordStatus {
    return (
      status === FinancialRecordStatus.CLEARED ||
      status === FinancialRecordStatus.RECONCILED
    )
  }
}
