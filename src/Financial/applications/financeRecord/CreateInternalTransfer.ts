import type { IFinancialYearRepository } from "@/ConsolidatedFinancial/domain"
import { FinancialMonthValidator } from "@/ConsolidatedFinancial/applications"
import { SearchAvailabilityAccount } from "@/FinanceConfig/applications"

import {
  FinanceRecord,
  FinancialConcept,
  FinancialRecordSource,
  FinancialRecordStatus,
  FinancialRecordType,
  INTERNAL_TRANSFER_CONCEPT_TAG,
  INTERNAL_TRANSFER_REFERENCE_DESTINATION,
  INTERNAL_TRANSFER_REFERENCE_SOURCE,
  type InternalTransferRequest,
  TypeOperationMoney,
} from "@/Financial/domain"
import {
  DatabaseTransaction,
  type DatabaseTransactionContext,
  IdentifyEntity,
  Logger,
} from "@/Shared/adapter"
import { GenericException } from "@/Shared/domain"
import type { IFinancialRecordRepository } from "@/Financial/domain/interfaces"
import type {
  IAvailabilityAccountRepository,
  IFinancialConceptRepository,
} from "@/FinanceConfig/domain"
import type { ApplyFinancialRecordEffects } from "./ApplyFinancialRecordEffects"
import { resolveAccountingPeriod } from "../helpers/FinancialAccountingPeriod"

export class CreateInternalTransfer {
  private logger = Logger(CreateInternalTransfer.name)

  constructor(
    private readonly financialYearRepository: IFinancialYearRepository,
    private readonly financialRecordRepository: IFinancialRecordRepository,
    private readonly availabilityAccountRepository: IAvailabilityAccountRepository,
    private readonly financialConceptRepository: IFinancialConceptRepository,
    private readonly applyFinancialRecordEffects: ApplyFinancialRecordEffects
  ) {}

  async execute(params: InternalTransferRequest): Promise<{
    transferId: string
    sourceFinancialRecordId: string
    destinationFinancialRecordId: string
  }> {
    this.logger.info("Create internal transfer", params)

    if (!Number.isFinite(params.amount) || Number(params.amount) <= 0) {
      throw new GenericException("Invalid amount for internal transfer")
    }

    if (params.fromAvailabilityAccountId === params.toAvailabilityAccountId) {
      throw new GenericException(
        "Source and destination accounts must be different"
      )
    }

    const transferDate = new Date(params.date)
    if (Number.isNaN(transferDate.getTime())) {
      throw new GenericException("Invalid transfer date")
    }

    const transferId = IdentifyEntity.get("internalTransfer")
    const amount = Math.abs(Number(params.amount))

    return await DatabaseTransaction.run(async (transaction) => {
      await new FinancialMonthValidator(this.financialYearRepository).validate(
        {
          churchId: params.churchId,
          month: transferDate.getUTCMonth() + 1,
          year: transferDate.getUTCFullYear(),
        },
        transaction
      )

      const sourceAccount = await new SearchAvailabilityAccount(
        this.availabilityAccountRepository
      ).execute(
        {
          availabilityAccountId: params.fromAvailabilityAccountId,
          churchId: params.churchId,
        },
        transaction
      )

      const destinationAccount = await new SearchAvailabilityAccount(
        this.availabilityAccountRepository
      ).execute(
        {
          availabilityAccountId: params.toAvailabilityAccountId,
          churchId: params.churchId,
        },
        transaction
      )

      if (sourceAccount.getSymbol() !== destinationAccount.getSymbol()) {
        throw new GenericException(
          "Internal transfer supports only accounts with the same currency"
        )
      }

      const transferConcept = await this.ensureTransferConcept(
        params.churchId,
        transaction
      )
      const customDescription = params.description?.trim()
      const sourceDescription =
        customDescription ||
        `Internal transfer to ${destinationAccount.getAccountName()}`
      const destinationDescription =
        customDescription ||
        `Internal transfer from ${sourceAccount.getAccountName()}`

      const sourceRecord = FinanceRecord.create({
        churchId: params.churchId,
        amount,
        date: transferDate,
        availabilityAccount: sourceAccount,
        description: sourceDescription,
        type: FinancialRecordType.OUTGO,
        status: FinancialRecordStatus.CLEARED,
        source: FinancialRecordSource.MANUAL,
        createdBy: params.createdBy,
        financialConcept: transferConcept,
        reference: {
          type: INTERNAL_TRANSFER_REFERENCE_SOURCE,
          entityId: transferId,
        },
      })

      const destinationRecord = FinanceRecord.create({
        churchId: params.churchId,
        amount,
        date: transferDate,
        availabilityAccount: destinationAccount,
        description: destinationDescription,
        type: FinancialRecordType.INCOME,
        status: FinancialRecordStatus.CLEARED,
        source: FinancialRecordSource.MANUAL,
        createdBy: params.createdBy,
        financialConcept: transferConcept,
        reference: {
          type: INTERNAL_TRANSFER_REFERENCE_DESTINATION,
          entityId: transferId,
        },
      })

      await this.financialRecordRepository.upsert(sourceRecord, transaction)
      await this.financialRecordRepository.upsert(
        destinationRecord,
        transaction
      )

      const period = resolveAccountingPeriod(transferDate)

      await this.applyFinancialRecordEffects.applyAccountMovement(
        {
          churchId: params.churchId,
          account: sourceAccount,
          amount,
          operationType: TypeOperationMoney.MONEY_OUT,
          concept: transferConcept.getName(),
          occurredAt: transferDate,
          period,
        },
        transaction
      )

      await this.applyFinancialRecordEffects.applyAccountMovement(
        {
          churchId: params.churchId,
          account: destinationAccount,
          amount,
          operationType: TypeOperationMoney.MONEY_IN,
          concept: transferConcept.getName(),
          occurredAt: transferDate,
          period,
        },
        transaction
      )

      return {
        transferId,
        sourceFinancialRecordId: sourceRecord.getFinancialRecordId(),
        destinationFinancialRecordId: destinationRecord.getFinancialRecordId(),
      }
    })
  }

  private async ensureTransferConcept(
    churchId: string,
    transaction: DatabaseTransactionContext
  ): Promise<FinancialConcept> {
    const byTag = await this.financialConceptRepository.one(
      {
        churchId,
        tag: INTERNAL_TRANSFER_CONCEPT_TAG,
      },
      { transaction }
    )

    if (
      !byTag ||
      byTag.getChurchId() !== churchId ||
      byTag.getTag() !== INTERNAL_TRANSFER_CONCEPT_TAG
    ) {
      throw new GenericException(
        "Internal transfer concept is not created, contact the system administrator"
      )
    }

    return byTag
  }
}
