import type { IPurchaseRepository } from "@/Purchases/domain/interfaces"
import {
  AccountType,
  AvailabilityAccount,
  CostCenter,
  type IFinancialConceptRepository,
  type IFinancialConfigurationRepository,
} from "@/FinanceConfig/domain"
import type { IQueueService } from "@/package/queue/domain"
import { DispatchCreateFinancialRecord } from "@/Financial/applications"
import type { RecordPurchaseRequest } from "@/Purchases/domain/requests"
import {
  FinancialRecordSource,
  FinancialRecordStatus,
  FinancialRecordType,
} from "@/Financial/domain"
import {
  buildPurchaseOperation,
  buildPurchaseFinancialJobId,
  Purchase,
  type PurchaseOperation,
} from "@/Purchases/domain"
import { FindCostCenterByCostCenterId } from "@/FinanceConfig/applications"
import { Logger, Urn } from "@/Shared/adapter"
import type { IStorageService } from "@/Shared/domain"

export class BasePurchaseRecord {
  private logger = Logger(BasePurchaseRecord.name)

  constructor(
    private readonly purchaseRepository: IPurchaseRepository,
    private readonly financialConfigurationRepository: IFinancialConfigurationRepository,
    protected queueService?: IQueueService,
    private readonly financialConcept?: IFinancialConceptRepository,
    protected readonly storage?: IStorageService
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
    >
  ) {
    this.logger.info(`RecordPurchase`, request)

    const costCenter = await new FindCostCenterByCostCenterId(
      this.financialConfigurationRepository
    ).execute(request.churchId, request.costCenterId)

    const operation =
      "financialConceptId" in request && "availabilityAccountId" in request
        ? buildPurchaseOperation(request as RecordPurchaseRequest)
        : undefined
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
      operation
    )

    this.logger.info(`RecordPurchase saving purchase`, purchase)
    const persistedPurchase = operation
      ? await this.purchaseRepository.persistIdempotently(purchase)
      : (await this.purchaseRepository.upsert(purchase), purchase)

    if (
      operation &&
      this.storage &&
      persistedPurchase.getInvoiceFile() !== request.invoice
    ) {
      try {
        await this.storage.deleteFile(request.invoice)
      } catch (error) {
        if (error instanceof Error) {
          Object.assign(error, { purchasePersisted: true })
        }
        throw error
      }
    }

    return { purchase: persistedPurchase, costCenter, operation }
  }

  protected async generateFinancialRecord(
    request: RecordPurchaseRequest,
    account: AvailabilityAccount,
    costCenter: CostCenter,
    purchase: Purchase,
    operation?: PurchaseOperation
  ) {
    const concept = await this.financialConcept!.one({
      financialConceptId: request.financialConceptId,
    })

    const financialRecordId =
      operation?.financialRecordId ??
      Urn.create({
        entity: "financialRecord",
        entityId: purchase.getPurchaseId(),
        churchId: purchase.getChurchId(),
      })

    const financialRecord = {
      financialConcept: concept!,
      financialRecordId,
      purchasePersisted: true,
      operationId: operation?.operationId,
      operationFingerprint: operation?.fingerprint,
      churchId: purchase.getChurchId(),
      amount: purchase.getTotal(),
      date: purchase.getPurchaseDate(),
      availabilityAccount: account,
      costCenter: { ...costCenter.toPrimitives() },
      voucher: purchase.getInvoiceFile(),
      description: purchase.getDescription(),
      createdBy: purchase.getCreatedBy() ?? request.createdBy,
      financialRecordType: FinancialRecordType.OUTGO,
      source: FinancialRecordSource.AUTO,
      status:
        account.getType() !== AccountType.CASH
          ? FinancialRecordStatus.CLEARED
          : FinancialRecordStatus.RECONCILED,
      reference: {
        type: Purchase.name,
        entityId: purchase.getPurchaseId(),
      },
    }

    const dispatcher = new DispatchCreateFinancialRecord(this.queueService!)
    if (operation) {
      await dispatcher.executeConfirmed(financialRecord, {
        jobId: buildPurchaseFinancialJobId(operation.operationId),
        rerunCompleted: true,
      })
    } else {
      await dispatcher.execute(financialRecord)
    }
  }
}
