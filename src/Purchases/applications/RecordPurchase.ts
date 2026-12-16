import type { IPurchaseRepository } from "../domain/interfaces"
import type { RecordPurchaseRequest } from "../domain/requests"

import type { IQueueService } from "@/package/queue/domain"
import type { IStorageService } from "@/Shared/domain"
import {
  FinancialRecordOperationConflict,
  FinancialRecordStatus,
} from "@/Financial/domain"
import type { IFinancialRecordRepository } from "@/Financial/domain/interfaces"
import { buildPurchaseOperation } from "@/Purchases/domain"
import { SearchAvailabilityAccount } from "@/FinanceConfig/applications"
import type {
  IAvailabilityAccountRepository,
  IFinancialConceptRepository,
  IFinancialConfigurationRepository,
} from "@/FinanceConfig/domain"
import { BasePurchaseRecord } from "@/Purchases/applications/BasePurchaseRecord.ts"

export class RecordPurchase extends BasePurchaseRecord {
  constructor(
    purchaseRepository: IPurchaseRepository,
    private readonly availabilityAccountRepository: IAvailabilityAccountRepository,
    financialConfigurationRepository: IFinancialConfigurationRepository,
    financialConcept: IFinancialConceptRepository,
    queueService: IQueueService,
    storage?: IStorageService,
    private readonly financialRecordRepository?: IFinancialRecordRepository
  ) {
    super(
      purchaseRepository,
      financialConfigurationRepository,
      queueService,
      financialConcept,
      storage
    )
  }

  async execute(request: RecordPurchaseRequest): Promise<void> {
    const requestedOperation = buildPurchaseOperation(request)
    if (requestedOperation && this.financialRecordRepository) {
      const existingFinancialRecord = await this.financialRecordRepository.one({
        churchId: request.churchId,
        financialRecordId: requestedOperation.financialRecordId,
      })

      if (existingFinancialRecord) {
        if (
          existingFinancialRecord.getOperationId() !==
            requestedOperation.operationId ||
          existingFinancialRecord.getOperationFingerprint() !==
            requestedOperation.fingerprint
        ) {
          throw new FinancialRecordOperationConflict(
            requestedOperation.operationId
          )
        }

        if (
          existingFinancialRecord.getStatus() === FinancialRecordStatus.VOID
        ) {
          if (this.storage && request.invoice) {
            await this.storage.deleteFile(request.invoice)
          }
          return
        }
      }
    }

    const account = await new SearchAvailabilityAccount(
      this.availabilityAccountRepository
    ).execute({ availabilityAccountId: request.availabilityAccountId! })

    const { purchase, costCenter, operation } = await this.basicRecord({
      ...request,
      availabilityAccount: account,
      paymentType: "cash",
    })

    try {
      await this.generateFinancialRecord(
        request,
        account,
        costCenter,
        purchase,
        operation
      )
    } catch (error) {
      if (error instanceof Error) {
        Object.assign(error, { purchasePersisted: true })
      }
      throw error
    }
  }
}
