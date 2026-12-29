import { McpReceiptDownload, type ReceiptReference } from "./McpReceiptDownload"
import { MCP_PURCHASE_RECORD_TOOL_POLICY } from "./McpPurchaseToolPolicy"
import type { ResolveMcpIdentity } from "@/SecuritySystem/applications/mcp/ResolveMcpIdentity"
import type {
  AuthorizeMcpTool,
  McpToolRequirement,
} from "@/SecuritySystem/applications/mcp/AuthorizeMcpTool"
import { Logger } from "@/Shared/adapter"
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
import { Purchase } from "@/Purchases/domain"
import { PurchaseMongoRepository } from "@/Purchases/infrastructure/persistence/PurchaseMongoRepository"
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
    private requirement: McpToolRequirement,
    private readonly receiptDownload: Pick<
      McpReceiptDownload,
      "download"
    > = McpReceiptDownload.configured()
  ) {}

  async prepare(
    reference: McpGrantReference,
    request: Omit<
      McpPurchaseSelection,
      "accountName" | "accountType" | "financialConceptName" | "costCenterName"
    >
  ) {
    const { account, concept, costCenter } = await this.select(
      reference.churchId,
      request
    )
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

  private async select(
    churchId: string,
    request: Pick<
      McpPurchaseSelection,
      "availabilityAccountId" | "financialConceptId" | "costCenterId" | "symbol"
    >
  ) {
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
    return { account, concept, costCenter }
  }

  private assertSelectionMatchesDraft(
    selection: Awaited<ReturnType<McpPurchasePreparation["select"]>>,
    draft: Pick<
      McpPurchaseSelection,
      "accountName" | "financialConceptName" | "costCenterName"
    >
  ): void {
    if (
      selection.account.getAccountName() !== draft.accountName ||
      selection.concept.getName() !== draft.financialConceptName ||
      selection.costCenter.getCostCenterName() !== draft.costCenterName
    )
      throw new McpPurchaseOperationError("MCP_PURCHASE_SELECTION_CHANGED")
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

  async confirmDelegated(
    reference: McpGrantReference,
    operationId: string,
    attachment?: { file: ReceiptReference; signal: AbortSignal }
  ) {
    const actor = await this.identity.execute(reference.userId)
    if (actor.churchId !== reference.churchId)
      throw new McpPurchaseOperationError("MCP_PURCHASE_NOT_FOUND")
    const status = await this.status(reference, operationId)
    await this.authorization.authorizeHuman(
      actor,
      reference,
      MCP_PURCHASE_RECORD_TOOL_POLICY
    )
    if (
      status.status !== McpPurchaseOperationStatus.PENDING &&
      status.status !== McpPurchaseOperationStatus.CONFIRMING
    )
      return status
    // Only an unclaimed draft needs the original file. CONFIRMING already
    // has an immutable invoice; retries resume the existing purchase.
    let invoiceFile: File | undefined
    if (status.status === McpPurchaseOperationStatus.PENDING) {
      if (!attachment)
        throw new GenericException("Original invoice is required")
      invoiceFile = await this.receiptDownload.download(
        attachment.file,
        attachment.signal
      )
      attachment.signal.throwIfAborted()
    }
    return this.confirm(reference.userId, operationId, invoiceFile, reference)
  }

  async confirm(
    userId: string,
    operationId: string,
    invoiceFile?: File,
    reference?: McpGrantReference
  ) {
    let actor = await this.identity.execute(userId)
    if (reference && actor.churchId !== reference.churchId)
      throw new McpPurchaseOperationError("MCP_PURCHASE_NOT_FOUND")
    let operation = await this.operations.one(
      reference
        ? { operationId, ...reference }
        : { operationId, userId, churchId: actor.churchId }
    )
    if (!operation)
      throw new McpPurchaseOperationError("MCP_PURCHASE_NOT_FOUND")
    const draft = operation.toPrimitives()
    const filter = {
      operationId,
      userId,
      churchId: draft.churchId,
      clientId: draft.clientId,
      grantId: draft.grantId,
    }
    const current = () => this.operations.one(filter).catch(() => null)
    const status = operation.statusAt(new Date())
    const requirement = reference
      ? MCP_PURCHASE_RECORD_TOOL_POLICY
      : this.requirement
    if (reference)
      await this.authorization.authorizeHuman(actor, reference, requirement)
    if (
      status !== McpPurchaseOperationStatus.PENDING &&
      status !== McpPurchaseOperationStatus.CONFIRMING
    )
      return purchaseOperationStatus(operation)
    if (!reference)
      await this.authorization.authorizeHuman(actor, draft, requirement)
    const payload = {
      availabilityAccountId: draft.availabilityAccountId,
      financialConceptId: draft.financialConceptId,
      costCenterId: draft.costCenterId,
      purchaseDate: draft.purchaseDate,
      total: draft.total,
      tax: draft.tax,
      description: draft.description,
      items: draft.items,
    }
    const cleanup = async (invoice: string) => {
      await StorageProviderService.getInstance()
        .deleteFile(invoice)
        .catch(() =>
          this.logger.warn("Purchase invoice cleanup failed", { operationId })
        )
    }
    if (status === McpPurchaseOperationStatus.PENDING) {
      if (!invoiceFile)
        throw new GenericException("Original invoice is required")
      // Manual payload preparation validates the period before storage.
      const { invoice } = await preparePurchasePayload(payload, actor, [
        invoiceFile,
      ])
      try {
        // An upload may outlive the grant. Re-resolve prior to the protocol claim.
        actor = await this.identity.execute(userId)
        if (reference && actor.churchId !== reference.churchId)
          throw new McpPurchaseOperationError("MCP_PURCHASE_NOT_FOUND")
        await this.authorization.authorizeHuman(actor, draft, requirement)
        const selection = await this.select(actor.churchId, draft)
        this.assertSelectionMatchesDraft(selection, draft)
      } catch (error) {
        await cleanup(invoice)
        throw error
      }
      try {
        await this.operations.beginConfirmation(operation, invoice, new Date())
      } catch {
        // Read the durable claim: a failed acknowledgement is not proof of failure.
      }
      const observed = await current()
      if (!observed)
        throw new McpPurchaseOperationError("MCP_PURCHASE_OUTCOME_UNKNOWN")
      operation = observed
      const state = operation.toPrimitives()
      if (state.status === McpPurchaseOperationStatus.CONFIRMING) {
        if (state.invoice !== invoice) await cleanup(invoice)
      } else if (state.status === McpPurchaseOperationStatus.CONFIRMED) {
        if (state.receipt.invoice !== invoice) await cleanup(invoice)
        return purchaseOperationStatus(operation)
      } else if (
        operation.statusAt(new Date()) !== McpPurchaseOperationStatus.PENDING
      ) {
        await cleanup(invoice)
        return purchaseOperationStatus(operation)
      } else {
        // Unknown claim outcome. Do not delete a potentially selected invoice.
        throw new McpPurchaseOperationError("MCP_PURCHASE_OUTCOME_UNKNOWN")
      }
    }
    const claimed = operation.toPrimitives()
    if (claimed.status !== McpPurchaseOperationStatus.CONFIRMING)
      return purchaseOperationStatus(operation)
    const sessionId = "mcp:" + operationId
    const purchaseId = Purchase.deterministicPurchaseId(
      draft.churchId,
      sessionId
    )
    const purchases = PurchaseMongoRepository.getInstance()
    const request = {
      ...payload,
      sessionId,
      churchId: draft.churchId,
      createdBy: actor.name,
      invoice: claimed.invoice,
    }
    // Like Telegram, replay uses the existing deterministic purchase identity
    // and its exact invoice. RecordPurchase performs the transactional validation.
    const existing = await purchases.one({
      purchaseId,
      churchId: draft.churchId,
    })
    if (existing && existing.getInvoiceFile() !== claimed.invoice)
      throw new GenericException(
        "Purchase operation conflicts with stored invoice"
      )
    if (!existing && status === McpPurchaseOperationStatus.CONFIRMING) {
      const selection = await this.select(actor.churchId, draft)
      this.assertSelectionMatchesDraft(selection, draft)
    }
    this.logger.info("Confirming paid purchase", {
      operationId,
      churchId: actor.churchId,
    })
    const record = createRecordPurchase()
    let purchase: Purchase
    try {
      purchase = await record.execute(request)
    } catch (error) {
      const winner = await purchases
        .one({ purchaseId, churchId: draft.churchId })
        .catch(() => null)
      if (winner && winner.getInvoiceFile() === claimed.invoice) {
        // The accounting commit may have succeeded before the caller received its response.
        // Existing RecordPurchase replay verifies the purchase and matching ledger.
        try {
          purchase = await record.execute(request)
        } catch (replayError) {
          if (replayError instanceof DomainException) throw replayError
          throw new McpPurchaseOperationError("MCP_PURCHASE_OUTCOME_UNKNOWN")
        }
      } else {
        if (error instanceof DomainException) throw error
        throw new McpPurchaseOperationError("MCP_PURCHASE_OUTCOME_UNKNOWN")
      }
    }
    try {
      await this.operations.completeConfirmation(
        operation,
        new Date(),
        purchase.getPurchaseId(),
        purchase.getInvoiceFile()
      )
    } catch {
      // The purchase is durable. Recover its receipt from the same operation on retry.
    }
    const completed = await current()
    if (!completed)
      throw new McpPurchaseOperationError("MCP_PURCHASE_OUTCOME_UNKNOWN")
    return purchaseOperationStatus(completed)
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
