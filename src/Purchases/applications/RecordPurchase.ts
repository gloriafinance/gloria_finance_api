import type { IPurchaseRepository } from "../domain/interfaces"
import type { RecordPurchaseRequest } from "../domain/requests"

import { SearchAvailabilityAccount } from "@/FinanceConfig/applications"
import { FinancialConceptNotFound } from "@/FinanceConfig/domain"
import type {
  IAvailabilityAccountRepository,
  IFinancialConceptRepository,
  IFinancialConfigurationRepository,
} from "@/FinanceConfig/domain"
import { BasePurchaseRecord } from "@/Purchases/applications/BasePurchaseRecord.ts"
import {
  FinancialRecordSource,
  FinancialRecordStatus,
  FinancialRecordType,
} from "@/Financial/domain"
import { Purchase } from "@/Purchases/domain"
import { AccountType } from "@/FinanceConfig/domain"
import type { CreateFinancialRecord } from "@/Financial/applications/financeRecord/CreateFinancialRecord"
import {
  DatabaseTransaction,
  type DatabaseTransactionContext,
  Logger,
} from "@/Shared/adapter"

export class RecordPurchase extends BasePurchaseRecord {
  private purchaseLogger = Logger(RecordPurchase.name)

  constructor(
    purchaseRepository: IPurchaseRepository,
    private readonly availabilityAccountRepository: IAvailabilityAccountRepository,
    financialConfigurationRepository: IFinancialConfigurationRepository,
    private readonly financialConceptRepository: IFinancialConceptRepository,
    private readonly createFinancialRecord: CreateFinancialRecord
  ) {
    super(purchaseRepository, financialConfigurationRepository)
  }

  async execute(request: RecordPurchaseRequest) {
    return await DatabaseTransaction.run(async (transaction) => {
      const account = await new SearchAvailabilityAccount(
        this.availabilityAccountRepository
      ).execute(
        { availabilityAccountId: request.availabilityAccountId! },
        transaction
      )

      const { purchase, costCenter } = await this.basicRecord(
        {
          ...request,
          availabilityAccount: account,
          paymentType: "cash",
        },
        transaction
      )

      await this.generateFinancialRecord(
        request,
        account,
        costCenter,
        purchase.getPurchaseId(),
        transaction
      )
    })
  }

  private async generateFinancialRecord(
    request: RecordPurchaseRequest,
    account: Awaited<ReturnType<SearchAvailabilityAccount["execute"]>>,
    costCenter: Awaited<
      ReturnType<BasePurchaseRecord["basicRecord"]>
    >["costCenter"],
    purchaseId: string,
    transaction: DatabaseTransactionContext
  ) {
    const concept = await this.financialConceptRepository.one(
      { financialConceptId: request.financialConceptId },
      { transaction }
    )

    if (!concept) {
      throw new FinancialConceptNotFound()
    }

    await this.createFinancialRecord.execute(
      {
        financialConcept: concept,
        churchId: request.churchId,
        amount: request.total,
        date: request.purchaseDate,
        availabilityAccount: account,
        costCenter: { ...costCenter.toPrimitives() },
        voucher: request.invoice,
        description: request.description,
        createdBy: request.createdBy,
        financialRecordType: FinancialRecordType.OUTGO,
        source: FinancialRecordSource.AUTO,
        status:
          account.getType() !== AccountType.CASH
            ? FinancialRecordStatus.CLEARED
            : FinancialRecordStatus.RECONCILED,
        reference: {
          type: Purchase.name,
          entityId: purchaseId,
        },
      },
      transaction
    )

    this.purchaseLogger.info(`Financial record registered for purchase`, {
      purchaseId,
    })
  }
}
