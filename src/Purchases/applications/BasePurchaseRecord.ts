import type { IPurchaseRepository } from "@/Purchases/domain/interfaces"
import {
  type AvailabilityAccount,
  type CostCenter,
  type IFinancialConfigurationRepository,
} from "@/FinanceConfig/domain"
import type { RecordPurchaseRequest } from "@/Purchases/domain/requests"
import { Purchase } from "@/Purchases/domain"
import { FindCostCenterByCostCenterId } from "@/FinanceConfig/applications"
import { Logger } from "@/Shared/adapter"
import type { DatabaseTransactionContext } from "@/Shared/adapter"

export class BasePurchaseRecord {
  private logger = Logger(BasePurchaseRecord.name)

  constructor(
    protected readonly purchaseRepository: IPurchaseRepository,
    private readonly financialConfigurationRepository: IFinancialConfigurationRepository
  ) {}

  protected async basicRecord(
    request: Omit<
      RecordPurchaseRequest & {
        availabilityAccount?: AvailabilityAccount
        paymentType: "cash" | "credit"
        accountPayable?: {
          accountPayableId: string
          amountPaid: number
          amountTotal: number
          installments: {
            installments: number
            installmentsPaid: number
          }
        }
      },
      "availabilityAccountId" | "financialConceptId"
    >,
    transaction?: DatabaseTransactionContext
  ): Promise<{ purchase: Purchase; costCenter: CostCenter }> {
    this.logger.info("RecordPurchase", {
      churchId: request.churchId,
      costCenterId: request.costCenterId,
      paymentType: request.paymentType,
    })

    const costCenter = await new FindCostCenterByCostCenterId(
      this.financialConfigurationRepository
    ).execute(request.churchId, request.costCenterId, transaction)

    const purchase = Purchase.create(
      request.churchId,
      new Date(request.purchaseDate),
      Number(request.total),
      Number(request.tax),
      request.description,
      request.invoice,
      costCenter,
      request.items,
      request.createdBy,
      request.paymentType,
      request.availabilityAccount,
      request.accountPayable,
      request.sessionId
    )

    this.logger.info("RecordPurchase saving purchase", {
      purchaseId: purchase.getPurchaseId(),
      churchId: request.churchId,
    })
    await this.purchaseRepository.upsert(purchase, transaction)

    return { purchase, costCenter }
  }
}
