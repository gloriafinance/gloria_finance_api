import type { ResolveMcpIdentity } from "@/SecuritySystem/applications/mcp/ResolveMcpIdentity"
import type {
  AuthorizeMcpTool,
  McpToolRequirement,
} from "@/SecuritySystem/applications/mcp/AuthorizeMcpTool"
import { DatabaseTransaction, Logger } from "@/Shared/adapter"
import { DomainException } from "@/Shared/domain/exceptions/domain-exception"
import { GenericException } from "@/Shared/domain"
import { StorageProviderService } from "@/Shared/infrastructure"
import type { McpGrantReference } from "../../domain/McpGrant"
import { AccountType, ConceptType } from "@/FinanceConfig/domain"
import {
  SearchAvailabilityAccount,
  FindFinancialConceptByChurchIdAndFinancialConceptId,
  FindCostCenterByCostCenterId,
} from "@/FinanceConfig/applications"
import {
  AvailabilityAccountMongoRepository,
  FinancialConceptMongoRepository,
  FinancialConfigurationMongoRepository,
} from "@/FinanceConfig/infrastructure/presistence"
import { FinancialMonthValidator } from "@/ConsolidatedFinancial/applications"
import { FinancialYearMongoRepository } from "@/ConsolidatedFinancial/infrastructure"
import { createRecordPurchase } from "@/Purchases/infrastructure/factories/PurchaseUseCaseFactory"
import { preparePurchasePayload } from "@/Purchases/infrastructure/services/PreparePurchasePayload.service"
import type { McpPurchaseSelection } from "../../domain/McpPurchaseOperation"
import {
  McpPurchaseOperation,
  McpPurchaseOperationStatus,
} from "../../domain/McpPurchaseOperation"
import { McpPurchaseOperationError } from "../../domain/exceptions/McpPurchaseOperationError"
import type { IMcpPurchaseOperationRepository } from "../../domain/interfaces/McpPurchaseOperationRepository.interface"

export class McpPurchasePreparation {
  private logger = Logger(McpPurchasePreparation.name)
  constructor(
    private operations: IMcpPurchaseOperationRepository,
    private identity: ResolveMcpIdentity,
    private authorization: AuthorizeMcpTool,
    private requirement: McpToolRequirement
  ) {}

  async prepare(
    reference: McpGrantReference,
    request: Omit<
      McpPurchaseSelection,
      "accountName" | "accountType" | "financialConceptName" | "costCenterName"
    >
  ) {
    const { churchId } = reference
    const [account, concept, costCenter] = await Promise.all([
      new SearchAvailabilityAccount(
        AvailabilityAccountMongoRepository.getInstance()
      ).execute({
        churchId,
        availabilityAccountId: request.availabilityAccountId,
        active: true,
      }),
      new FindFinancialConceptByChurchIdAndFinancialConceptId(
        FinancialConceptMongoRepository.getInstance()
      ).execute(churchId, request.financialConceptId),
      new FindCostCenterByCostCenterId(
        FinancialConfigurationMongoRepository.getInstance()
      ).execute(churchId, request.costCenterId),
    ])
    if (
      account.getType() === AccountType.INVESTMENT ||
      account.getSymbol() !== request.symbol ||
      concept.getType() !== ConceptType.PURCHASE ||
      costCenter.toPrimitives().active !== true
    )
      throw new GenericException("Purchase selection unavailable")
    await new FinancialMonthValidator(
      FinancialYearMongoRepository.getInstance()
    ).validate({
      churchId,
      year: request.purchaseDate.getUTCFullYear(),
      month: request.purchaseDate.getUTCMonth() + 1,
    })
    const operation = McpPurchaseOperation.create(
      reference,
      {
        ...request,
        accountName: account.getAccountName(),
        accountType: account.getType(),
        financialConceptName: concept.getName(),
        costCenterName: costCenter.getCostCenterName(),
      },
      new Date()
    )
    await this.operations.create(operation)
    return operation
  }

  async status(reference: McpGrantReference, operationId: string) {
    const operation = await this.operations.one({ operationId, ...reference })
    if (!operation) throw new GenericException("Purchase operation not found")
    return purchaseOperationStatus(operation)
  }

  private async owned(
    userId: string,
    operationId: string
  ): Promise<McpPurchaseOperation> {
    const identity = await this.identity.execute(userId)
    const operation = await this.operations.one({
      operationId,
      userId,
      churchId: identity.churchId,
    })
    if (!operation)
      throw new McpPurchaseOperationError("MCP_PURCHASE_NOT_FOUND")
    return operation
  }

  async preview(userId: string, operationId: string) {
    const operation = await this.owned(userId, operationId)
    const {
      accountName,
      accountType,
      financialConceptName,
      costCenterName,
      symbol,
      total,
      tax,
      purchaseDate,
      description,
      items,
    } = operation.toPrimitives()
    return {
      ...purchaseOperationStatus(operation),
      accountName,
      accountType,
      financialConceptName,
      costCenterName,
      symbol,
      total,
      tax,
      purchaseDate: purchaseDate.toISOString().slice(0, 10),
      description,
      items,
    }
  }

  async confirm(userId: string, operationId: string, invoiceFile: File) {
    let actor = await this.identity.execute(userId)
    const operation = await this.operations.one({
      operationId,
      userId,
      churchId: actor.churchId,
    })
    if (!operation)
      throw new McpPurchaseOperationError("MCP_PURCHASE_NOT_FOUND")
    const draft = operation.toPrimitives()
    if (operation.statusAt(new Date()) !== McpPurchaseOperationStatus.PENDING)
      return purchaseOperationStatus(operation)
    await this.authorization.authorizeHuman(actor, draft, this.requirement)
    // External storage is outside the Mongo transaction. The unique object
    // is removed only when the transaction definitely did not reference it.
    const request = await preparePurchasePayload(
      {
        availabilityAccountId: draft.availabilityAccountId,
        financialConceptId: draft.financialConceptId,
        costCenterId: draft.costCenterId,
        purchaseDate: draft.purchaseDate,
        total: draft.total,
        tax: draft.tax,
        description: draft.description,
        items: draft.items,
      },
      actor,
      [invoiceFile]
    )
    const invoice = request.invoice
    const filter = {
      operationId,
      userId,
      churchId: draft.churchId,
      clientId: draft.clientId,
      grantId: draft.grantId,
    }
    const cleanup = async () => {
      await StorageProviderService.getInstance()
        .deleteFile(invoice)
        .catch(() =>
          this.logger.warn("Purchase invoice cleanup failed", { operationId })
        )
    }
    // Upload can outlive the grant or ERP permissions. Re-resolve the
    // current actor before entering the financial transaction.
    try {
      actor = await this.identity.execute(userId)
      await this.authorization.authorizeHuman(actor, draft, this.requirement)
    } catch (error) {
      await cleanup()
      throw error
    }
    this.logger.info("Confirming paid purchase", {
      operationId,
      churchId: actor.churchId,
    })
    try {
      const result = await DatabaseTransaction.run(async (tx) => {
        const current = await this.operations.one(filter, { transaction: tx })
        if (!current)
          throw new McpPurchaseOperationError("MCP_PURCHASE_NOT_FOUND")
        if (current.statusAt(new Date()) !== McpPurchaseOperationStatus.PENDING)
          return current
        const purchase = await createRecordPurchase().execute(
          { ...request, createdBy: actor.name },
          tx
        )
        // CAS after the existing case; failure rolls back the purchase AND all ledger effects.
        if (
          !(await this.operations.confirmPending(
            operation,
            new Date(),
            purchase.getPurchaseId(),
            invoice,
            tx
          ))
        )
          throw new McpPurchaseOperationError("MCP_PURCHASE_SELECTION_CHANGED")
        const committed = await this.operations.one(filter, { transaction: tx })
        if (!committed)
          throw new McpPurchaseOperationError("MCP_PURCHASE_OUTCOME_UNKNOWN")
        return committed
      })
      const data = result.toPrimitives()
      if (
        data.status !== McpPurchaseOperationStatus.CONFIRMED ||
        data.receipt.invoice !== invoice
      )
        await cleanup()
      return purchaseOperationStatus(result)
    } catch (error) {
      const observed = await this.operations.one(filter).catch(() => null)
      const state = observed?.toPrimitives()
      if (state?.status === McpPurchaseOperationStatus.CONFIRMED && observed) {
        if (state.receipt.invoice !== invoice) await cleanup()
        return purchaseOperationStatus(observed)
      }
      // Domain rejection aborts the callback before commit. Unknown commit
      // outcome is not proof that the invoice is unreferenced.
      if (
        error instanceof DomainException &&
        error.name !== "MCP_PURCHASE_OUTCOME_UNKNOWN"
      ) {
        await cleanup()
        throw error
      }
      throw new McpPurchaseOperationError("MCP_PURCHASE_OUTCOME_UNKNOWN")
    }
  }

  async cancel(userId: string, operationId: string) {
    const operation = await this.owned(userId, operationId)
    const draft = operation.toPrimitives()
    if (operation.statusAt(new Date()) !== McpPurchaseOperationStatus.PENDING)
      return purchaseOperationStatus(operation)
    try {
      await this.operations.cancelPending(operation, new Date())
    } catch {
      // Recover from the observed state below, not the write acknowledgement.
    }
    const current = await this.operations
      .one({
        operationId,
        userId,
        churchId: draft.churchId,
        grantId: draft.grantId,
        clientId: draft.clientId,
      })
      .catch(() => null)
    if (
      !current ||
      current.statusAt(new Date()) === McpPurchaseOperationStatus.PENDING
    )
      throw new McpPurchaseOperationError("MCP_PURCHASE_OUTCOME_UNKNOWN")
    return purchaseOperationStatus(current)
  }
}

export function purchaseOperationStatus(operation: McpPurchaseOperation) {
  const data = operation.toPrimitives()
  return {
    operationId: data.operationId,
    status: operation.statusAt(new Date()),
    expiresAt: data.expiresAt.toISOString(),
    ...(data.status === McpPurchaseOperationStatus.CONFIRMED
      ? {
          receipt: {
            purchaseId: data.receipt.purchaseId,
            confirmedAt: data.receipt.confirmedAt.toISOString(),
          },
        }
      : {}),
  }
}
