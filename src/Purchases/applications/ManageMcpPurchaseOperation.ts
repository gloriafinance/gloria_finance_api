import type { ResolveMcpIdentity } from "@/SecuritySystem/applications/mcp/ResolveMcpIdentity"
import type {
  AuthorizeMcpTool,
  McpToolRequirement,
} from "@/SecuritySystem/applications/mcp/AuthorizeMcpTool"
import { DatabaseTransaction, Logger } from "@/Shared/adapter"
import { DomainException } from "@/Shared/domain/exceptions/domain-exception"
import { PDFDocument } from "pdf-lib"
import type { IStorageService } from "@/Shared/domain"
import {
  McpPurchaseOperation,
  McpPurchaseOperationStatus,
} from "../domain/McpPurchaseOperation"
import { McpPurchaseOperationError } from "../domain/exceptions/McpPurchaseOperationError"
import type { IMcpPurchaseOperationRepository } from "../domain/interfaces/McpPurchaseOperationRepository.interface"
import type { RecordPurchase } from "./RecordPurchase"
import { purchaseOperationStatus } from "./GetMcpPurchaseOperationStatus"

export class ManageMcpPurchaseOperation {
  private logger = Logger(ManageMcpPurchaseOperation.name)
  constructor(
    private operations: IMcpPurchaseOperationRepository,
    private identity: ResolveMcpIdentity,
    private authorization: AuthorizeMcpTool,
    private requirement: McpToolRequirement,
    private recordPurchase: RecordPurchase,
    private storage: Pick<IStorageService, "uploadFile" | "deleteFile">
  ) {}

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
    try {
      const bytes = new Uint8Array(await invoiceFile.arrayBuffer())
      const header = new TextDecoder().decode(bytes.subarray(0, 5))
      if (header !== "%PDF-" || !(await PDFDocument.load(bytes)).getPageCount())
        throw new Error("Not a PDF")
    } catch {
      throw new McpPurchaseOperationError("MCP_PURCHASE_INVALID_INVOICE")
    }
    const invoice = await this.storage.uploadFile(invoiceFile)
    const filter = {
      operationId,
      userId,
      churchId: draft.churchId,
      clientId: draft.clientId,
      grantId: draft.grantId,
    }
    const cleanup = async () => {
      await this.storage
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
        const purchase = await this.recordPurchase.execute(
          {
            churchId: actor.churchId,
            createdBy: actor.name,
            availabilityAccountId: draft.availabilityAccountId,
            financialConceptId: draft.financialConceptId,
            costCenterId: draft.costCenterId,
            purchaseDate: draft.purchaseDate,
            total: draft.total,
            tax: draft.tax,
            description: draft.description,
            items: draft.items,
            invoice,
          },
          tx,
          draft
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
