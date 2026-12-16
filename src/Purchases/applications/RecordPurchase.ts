import type { IPurchaseRepository } from "../domain/interfaces"
import type { RecordPurchaseRequest } from "../domain/requests"

import type { IQueueService } from "@/package/queue/domain"
import type { IStorageService } from "@/Shared/domain"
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
    storage?: IStorageService
  ) {
    super(
      purchaseRepository,
      financialConfigurationRepository,
      queueService,
      financialConcept,
      storage
    )
  }

  async execute(request: RecordPurchaseRequest) {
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
