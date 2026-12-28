import {
  AccountType,
  ConceptType,
  type IAvailabilityAccountRepository,
  type IFinancialConceptRepository,
  type IFinancialConfigurationRepository,
} from "@/FinanceConfig/domain"
import type { ResolveMcpIdentity } from "@/SecuritySystem/applications/mcp/ResolveMcpIdentity"
import type {
  AuthorizeMcpTool,
  McpToolRequirement,
} from "@/SecuritySystem/applications/mcp/AuthorizeMcpTool"
import { DatabaseTransaction, Logger } from "@/Shared/adapter"
import { DomainException } from "@/Shared/domain/exceptions/domain-exception"
import {
  FinancialRecordSource,
  FinancialRecordStatus,
  FinancialRecordType,
} from "../../domain/enums/FinancialRecordType.enum"
import {
  McpExpenseOperation,
  McpExpenseOperationStatus,
} from "../../domain/McpExpenseOperation"
import { McpExpenseOperationError } from "../../domain/exceptions/McpExpenseOperationError"
import type { IMcpExpenseOperationRepository } from "../../domain/interfaces/McpExpenseOperationRepository.interface"
import type { CreateFinancialRecord } from "./CreateFinancialRecord"
import { expenseOperationStatus } from "./GetMcpExpenseOperationStatus"

export class ManageMcpExpenseOperation {
  private logger = Logger(ManageMcpExpenseOperation.name)

  constructor(
    private readonly operations: IMcpExpenseOperationRepository,
    private readonly identity: ResolveMcpIdentity,
    private readonly authorization: AuthorizeMcpTool,
    private readonly requirement: McpToolRequirement,
    private readonly accounts: IAvailabilityAccountRepository,
    private readonly concepts: IFinancialConceptRepository,
    private readonly configuration: IFinancialConfigurationRepository,
    private readonly createFinancialRecord: CreateFinancialRecord
  ) {}

  private async owned(
    userId: string,
    operationId: string
  ): Promise<McpExpenseOperation> {
    const identity = await this.identity.execute(userId)
    const operation = await this.operations.one({
      operationId,
      userId,
      churchId: identity.churchId,
    })
    if (!operation) throw new McpExpenseOperationError("MCP_EXPENSE_NOT_FOUND")
    return operation
  }

  async preview(userId: string, operationId: string) {
    const operation = await this.owned(userId, operationId)
    const {
      accountName,
      financialConceptName,
      costCenterName,
      accountType,
      symbol,
      amount,
      date,
      description,
    } = operation.toPrimitives()
    return {
      ...expenseOperationStatus(operation),
      accountName,
      financialConceptName,
      costCenterName,
      accountType,
      symbol,
      amount,
      date: date.toISOString().slice(0, 10),
      description,
    }
  }

  async confirm(userId: string, operationId: string) {
    // Resolve the current actor once before reading the person's own church
    // draft. Only that persisted draft supplies the grant and client.
    const actor = await this.identity.execute(userId)
    const operation = await this.operations.one({
      operationId,
      userId,
      churchId: actor.churchId,
    })
    if (!operation) throw new McpExpenseOperationError("MCP_EXPENSE_NOT_FOUND")
    const draft = operation.toPrimitives()
    const filter = {
      operationId,
      userId,
      churchId: draft.churchId,
      grantId: draft.grantId,
      clientId: draft.clientId,
    }
    if (operation.statusAt(new Date()) !== McpExpenseOperationStatus.PENDING) {
      // Terminal replays and receipts belong to the person's current church,
      // even if the originating app has since been disconnected.
      return expenseOperationStatus(operation)
    }
    await this.authorization.authorizeHuman(actor, draft, this.requirement)
    this.logger.info("Confirming paid expense", {
      operationId,
      churchId: actor.churchId,
    })

    try {
      return await DatabaseTransaction.run(async (tx) => {
        const confirmedAt = new Date()
        // Claim and durable receipt are written inside the same transaction
        // as the ledger. No observer can see a partial confirmation.
        if (
          !(await this.operations.confirmPending(operation, confirmedAt, tx))
        ) {
          const current = await this.operations.one(filter, { transaction: tx })
          if (
            !current ||
            current.statusAt(confirmedAt) === McpExpenseOperationStatus.PENDING
          )
            throw new McpExpenseOperationError("MCP_EXPENSE_OUTCOME_UNKNOWN")
          return expenseOperationStatus(current)
        }
        const account = await this.accounts.one(
          {
            churchId: draft.churchId,
            availabilityAccountId: draft.availabilityAccountId,
            active: true,
            accountType: draft.accountType,
          },
          { transaction: tx }
        )
        const concept = await this.concepts.one(
          {
            churchId: draft.churchId,
            financialConceptId: draft.financialConceptId,
            active: true,
            type: ConceptType.OUTGO,
          },
          { transaction: tx }
        )
        const center = await this.configuration.findCostCenterByCostCenterId(
          draft.costCenterId,
          draft.churchId,
          tx
        )
        // Compare the material contents shown to the person, not the
        // ownership/type predicates already guaranteed by the lookup.
        if (
          !account ||
          !concept ||
          !center ||
          center.getChurchId() !== draft.churchId ||
          center.toPrimitives().active !== true ||
          center.getCostCenterName() !== draft.costCenterName ||
          account.getSymbol() !== draft.symbol ||
          account.getAccountName() !== draft.accountName ||
          concept.getName() !== draft.financialConceptName
        ) {
          throw new McpExpenseOperationError("MCP_EXPENSE_SELECTION_CHANGED")
        }
        await this.createFinancialRecord.execute(
          {
            financialRecordId: draft.financialRecordId,
            churchId: actor.churchId,
            amount: draft.amount,
            date: draft.date,
            description: draft.description,
            financialRecordType: FinancialRecordType.OUTGO,
            source: FinancialRecordSource.MANUAL,
            status: FinancialRecordStatus.CLEARED,
            financialConcept: concept,
            costCenter: center,
            availabilityAccount: account,
            createdBy: actor.name,
          },
          tx
        )
        return {
          operationId,
          status: McpExpenseOperationStatus.CONFIRMED,
          expiresAt: draft.expiresAt.toISOString(),
          receipt: {
            financialRecordId: draft.financialRecordId,
            confirmedAt: confirmedAt.toISOString(),
          },
        }
      })
    } catch (error) {
      // A failed response or commit acknowledgement is not proof of failure.
      // Report success only after observing the exact majority-durable receipt.
      const observed = await this.operations.one(filter).catch(() => null)
      if (
        observed?.toPrimitives().status === McpExpenseOperationStatus.CONFIRMED
      ) {
        return expenseOperationStatus(observed)
      }
      if (error instanceof DomainException) throw error
      throw new McpExpenseOperationError("MCP_EXPENSE_OUTCOME_UNKNOWN")
    }
  }

  async cancel(userId: string, operationId: string) {
    const operation = await this.owned(userId, operationId)
    const draft = operation.toPrimitives()
    if (operation.statusAt(new Date()) !== McpExpenseOperationStatus.PENDING)
      return expenseOperationStatus(operation)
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
      current.statusAt(new Date()) === McpExpenseOperationStatus.PENDING
    )
      throw new McpExpenseOperationError("MCP_EXPENSE_OUTCOME_UNKNOWN")
    return expenseOperationStatus(current)
  }
}
