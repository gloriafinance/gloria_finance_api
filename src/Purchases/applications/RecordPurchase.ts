import { GenericException } from "@/Shared/domain"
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
import { Purchase, PurchaseOperationConflict } from "@/Purchases/domain"
import { AccountType, ConceptType } from "@/FinanceConfig/domain"
import type { CreateFinancialRecord } from "@/Financial/applications/financeRecord/CreateFinancialRecord"
import type { IFinancialRecordRepository } from "@/Financial/domain/interfaces"
import {
  DatabaseTransaction,
  type DatabaseTransactionContext,
  Logger,
} from "@/Shared/adapter"

export type PurchaseSelection = {
  accountName: string
  accountType: AccountType
  symbol: string
  financialConceptName: string
  costCenterName: string
}

export class RecordPurchase extends BasePurchaseRecord {
  private purchaseLogger = Logger(RecordPurchase.name)

  constructor(
    purchaseRepository: IPurchaseRepository,
    private readonly availabilityAccountRepository: IAvailabilityAccountRepository,
    financialConfigurationRepository: IFinancialConfigurationRepository,
    private readonly financialConceptRepository: IFinancialConceptRepository,
    private readonly createFinancialRecord: CreateFinancialRecord,
    private readonly financialRecordRepository: IFinancialRecordRepository
  ) {
    super(purchaseRepository, financialConfigurationRepository)
  }

  async execute(
    request: RecordPurchaseRequest,
    transaction?: DatabaseTransactionContext,
    expectedSelection?: PurchaseSelection
  ): Promise<Purchase> {
    const deterministicPurchaseId = request.sessionId
      ? Purchase.deterministicPurchaseId(request.churchId, request.sessionId)
      : undefined

    const run = async (transaction: DatabaseTransactionContext) => {
      if (deterministicPurchaseId) {
        const existing = await this.purchaseRepository.one(
          {
            purchaseId: deterministicPurchaseId,
            churchId: request.churchId,
          },
          { transaction }
        )
        const financialRecords = await this.findFinancialRecords(
          deterministicPurchaseId,
          request.churchId,
          transaction
        )

        if (!existing && financialRecords.length > 0) {
          throw new PurchaseOperationConflict(
            "Purchase operation has a financial record but no purchase"
          )
        }

        if (existing) {
          await this.validateExistingPurchase(
            existing,
            request,
            financialRecords
          )
          return existing
        }
      }

      const account = await new SearchAvailabilityAccount(
        this.availabilityAccountRepository
      ).execute(
        {
          availabilityAccountId: request.availabilityAccountId,
          ...(expectedSelection && {
            churchId: request.churchId,
            active: true,
          }),
        },
        transaction
      )

      if (
        expectedSelection &&
        (account.getType() === AccountType.INVESTMENT ||
          account.getType() !== expectedSelection.accountType ||
          account.getAccountName() !== expectedSelection.accountName ||
          account.getSymbol() !== expectedSelection.symbol)
      )
        throw new GenericException("Purchase selection changed")

      const { purchase, costCenter } = await this.basicRecord(
        {
          ...request,
          availabilityAccount: account,
          paymentType: "cash",
        },
        transaction
      )

      if (
        expectedSelection &&
        (costCenter.toPrimitives().active !== true ||
          costCenter.getCostCenterName() !== expectedSelection.costCenterName)
      )
        throw new GenericException("Purchase selection changed")

      await this.generateFinancialRecord(
        request,
        account,
        costCenter,
        purchase.getPurchaseId(),
        transaction,
        expectedSelection
      )

      return purchase
    }
    if (transaction) return run(transaction)
    try {
      return await DatabaseTransaction.run(run)
    } catch (error) {
      if (!deterministicPurchaseId || !isPurchaseIdDuplicate(error)) {
        throw error
      }

      // The duplicate-key transaction is already aborted. Read the committed
      // winner without the aborted transaction and validate it before returning.
      const winner = await this.purchaseRepository.one({
        purchaseId: deterministicPurchaseId,
        churchId: request.churchId,
      })

      if (!winner) {
        throw error
      }

      await this.validateExistingPurchase(winner, request)
      return winner
    }
  }

  private async findFinancialRecords(
    deterministicPurchaseId: string,
    churchId: string,
    transaction?: DatabaseTransactionContext
  ) {
    return this.financialRecordRepository.many(
      {
        churchId,
        "reference.type": Purchase.name,
        "reference.entityId": deterministicPurchaseId,
      },
      { transaction }
    )
  }

  private async validateExistingPurchase(
    purchase: Purchase,
    request: RecordPurchaseRequest,
    financialRecords?: Awaited<ReturnType<IFinancialRecordRepository["many"]>>
  ): Promise<void> {
    if (
      !purchase.matchesRequest({
        churchId: request.churchId,
        purchaseDate: new Date(request.purchaseDate),
        total: request.total,
        tax: request.tax,
        description: request.description,
        invoice: request.invoice,
        items: request.items,
        costCenterId: request.costCenterId,
      })
    ) {
      throw new PurchaseOperationConflict()
    }

    const records =
      financialRecords ??
      (await this.findFinancialRecords(
        Purchase.deterministicPurchaseId(request.churchId, request.sessionId!),
        request.churchId
      ))

    if (records.length !== 1) {
      throw new PurchaseOperationConflict(
        "Purchase operation is not linked to exactly one financial record"
      )
    }

    const financialRecord = records[0]
    if (!financialRecord) {
      throw new PurchaseOperationConflict(
        "Purchase operation is not linked to a financial record"
      )
    }
    if (financialRecord.getStatus() === FinancialRecordStatus.VOID) {
      throw new PurchaseOperationConflict(
        "Purchase operation is linked to a void financial record"
      )
    }
    if (
      financialRecord.getStatus() !== FinancialRecordStatus.CLEARED &&
      financialRecord.getStatus() !== FinancialRecordStatus.RECONCILED
    ) {
      throw new PurchaseOperationConflict(
        "Purchase operation is linked to an unsettled financial record"
      )
    }
    const concept = financialRecord.getFinancialConcept()
    const reference = financialRecord.getReference()
    const datesMatch =
      new Date(financialRecord.getDate()).getTime() ===
      new Date(request.purchaseDate).getTime()

    if (
      financialRecord.getChurchId() !== request.churchId ||
      financialRecord.getAmount() !== Math.abs(Number(request.total)) ||
      !datesMatch ||
      financialRecord.getType() !== FinancialRecordType.OUTGO ||
      financialRecord.getAvailabilityAccountId() !==
        request.availabilityAccountId ||
      financialRecord.getCostCenterId() !== request.costCenterId ||
      concept?.getFinancialConceptId() !== request.financialConceptId ||
      financialRecord.getVoucher() !== request.invoice ||
      reference?.type !== Purchase.name ||
      reference?.entityId !== purchase.getPurchaseId()
    ) {
      throw new PurchaseOperationConflict()
    }
  }

  private async generateFinancialRecord(
    request: RecordPurchaseRequest,
    account: Awaited<ReturnType<SearchAvailabilityAccount["execute"]>>,
    costCenter: Awaited<
      ReturnType<BasePurchaseRecord["basicRecord"]>
    >["costCenter"],
    purchaseId: string,
    transaction: DatabaseTransactionContext,
    expectedSelection?: PurchaseSelection
  ) {
    const concept = await this.financialConceptRepository.one(
      {
        financialConceptId: request.financialConceptId,
        ...(expectedSelection && {
          churchId: request.churchId,
          active: true,
          type: ConceptType.PURCHASE,
        }),
      },
      { transaction }
    )

    if (!concept) {
      throw new FinancialConceptNotFound()
    }

    if (
      expectedSelection &&
      concept.getName() !== expectedSelection.financialConceptName
    )
      throw new GenericException("Purchase selection changed")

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

function isPurchaseIdDuplicate(error: unknown): boolean {
  if (!error || typeof error !== "object") return false

  const duplicate = error as {
    code?: unknown
    index?: unknown
    keyPattern?: Record<string, unknown>
  }

  if (duplicate.code !== 11000) return false
  if (duplicate.index === "idx_purchaseId_unique") return true

  return (
    duplicate.keyPattern !== undefined &&
    Object.keys(duplicate.keyPattern).length === 1 &&
    duplicate.keyPattern.purchaseId === 1
  )
}
