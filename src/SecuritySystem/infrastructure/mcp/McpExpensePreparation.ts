import { AccountType, ConceptType } from "@/FinanceConfig/domain"
import type {
  SearchAvailabilityAccount,
  FindFinancialConceptByChurchIdAndFinancialConceptId,
  FindCostCenterByCostCenterId,
} from "@/FinanceConfig/applications"
import type { FinancialRecordRequest } from "@/Financial/domain/requests/FinancialRecord.request"
import type { McpGrantReference } from "@/SecuritySystem/domain/McpGrant"
import type { DatabaseTransactionContext } from "@/Shared/adapter"
import { GenericException } from "@/Shared/domain"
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
} from "@/Financial/domain/enums/FinancialRecordType.enum"
import {
  McpExpenseOperation,
  McpExpenseOperationStatus,
} from "@/SecuritySystem/domain/McpExpenseOperation"
import { McpExpenseOperationError } from "@/SecuritySystem/domain/exceptions/McpExpenseOperationError"
import type { McpExpenseOperationMongoRepository } from "../persistence/McpExpenseOperationMongoRepository"
import type { CreateFinancialRecord } from "@/Financial/applications/financeRecord/CreateFinancialRecord"
import { MCP_EXPENSE_RECORD_TOOL_POLICY } from "./McpExpenseRecordToolPolicy"

export type McpExpenseRequest = FinancialRecordRequest & {
  costCenterId: string
  symbol: string
}

/** MCP protocol state and adapter; the ledger and catalogue rules stay in existing Financial/FinanceConfig cases. */
export class McpExpensePreparation {
  private logger = Logger(McpExpensePreparation.name)

  constructor(
    private readonly operations: Pick<
      McpExpenseOperationMongoRepository,
      "one" | "create" | "confirmPending" | "cancelPending"
    >,
    private readonly identity: Pick<ResolveMcpIdentity, "execute">,
    private readonly authorization: Pick<AuthorizeMcpTool, "authorizeHuman">,
    private readonly requirement: McpToolRequirement,
    private readonly accounts: Pick<SearchAvailabilityAccount, "execute">,
    private readonly concepts: Pick<
      FindFinancialConceptByChurchIdAndFinancialConceptId,
      "execute"
    >,
    private readonly centers: Pick<FindCostCenterByCostCenterId, "execute">,
    private readonly createFinancialRecord: Pick<
      CreateFinancialRecord,
      "execute"
    >
  ) {}

  private async selection(
    churchId: string,
    request: McpExpenseRequest,
    transaction?: DatabaseTransactionContext
  ) {
    const account = await this.accounts.execute(
      {
        churchId,
        availabilityAccountId: request.availabilityAccountId,
        active: true,
      },
      transaction
    )
    const concept = await this.concepts.execute(
      churchId,
      request.financialConceptId,
      transaction
    )
    const center = await this.centers.execute(
      churchId,
      request.costCenterId,
      transaction
    )
    if (
      account.getType() === AccountType.INVESTMENT ||
      concept.getType() !== ConceptType.OUTGO ||
      center.getChurchId() !== churchId ||
      center.toPrimitives().active !== true
    ) {
      throw new GenericException("Expense selection is unavailable")
    }
    if (account.getSymbol() !== request.symbol)
      throw new GenericException(
        "Selected account does not match the requested currency"
      )
    return { account, concept, center }
  }

  async prepare(reference: McpGrantReference, request: McpExpenseRequest) {
    const { account, concept, center } = await this.selection(
      reference.churchId,
      request
    )
    const operation = McpExpenseOperation.create(
      reference,
      {
        ...request,
        accountName: account.getAccountName(),
        accountType: account.getType(),
        financialConceptName: concept.getName(),
        costCenterName: center.getCostCenterName(),
      },
      new Date()
    )
    await this.operations.create(operation)
    this.logger.info("Expense operation prepared", {
      operationId: operation.toPrimitives().operationId,
    })
    return operation
  }

  async status(reference: McpGrantReference, operationId: string) {
    const operation = await this.operations.one({ operationId, ...reference })
    if (!operation) throw new McpExpenseOperationError("MCP_EXPENSE_NOT_FOUND")
    return expenseOperationStatus(operation)
  }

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
    return this.confirmWithRequirement(userId, operationId, this.requirement)
  }

  /**
   * MCP delegated recording.  The tool has already required the record scope,
   * but this second fresh grant check binds the operation to the exact
   * user/church/client/grant that created it.  It deliberately shares the CAS,
   * ledger and durable receipt flow with first-party confirmation.
   */
  async confirmDelegated(reference: McpGrantReference, operationId: string) {
    return this.confirmWithRequirement(
      reference.userId,
      operationId,
      MCP_EXPENSE_RECORD_TOOL_POLICY,
      reference
    )
  }

  private async confirmWithRequirement(
    userId: string,
    operationId: string,
    requirement: McpToolRequirement,
    reference?: McpGrantReference
  ) {
    // First-party uses the actor's current church and the persisted binding.
    // Delegated calls must match the caller's complete binding from the start.
    const actor = await this.identity.execute(userId)
    if (reference && actor.churchId !== reference.churchId)
      throw new McpExpenseOperationError("MCP_EXPENSE_NOT_FOUND")
    const operation = await this.operations.one(
      reference
        ? { operationId, ...reference }
        : { operationId, userId, churchId: actor.churchId }
    )
    if (!operation) throw new McpExpenseOperationError("MCP_EXPENSE_NOT_FOUND")
    const draft = operation.toPrimitives()
    const filter = {
      operationId,
      userId,
      churchId: draft.churchId,
      grantId: draft.grantId,
      clientId: draft.clientId,
    }
    if (reference)
      await this.authorization.authorizeHuman(actor, reference, requirement)
    if (operation.statusAt(new Date()) !== McpExpenseOperationStatus.PENDING) {
      // First-party terminal receipts remain available after disconnect.
      // Delegated replays have already rechecked the exact active grant.
      return expenseOperationStatus(operation)
    }
    if (!reference)
      await this.authorization.authorizeHuman(actor, draft, requirement)
    this.logger.info("Confirming paid expense", {
      operationId,
      churchId: actor.churchId,
      channel: reference ? "delegated" : "first-party",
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
        const { account, concept, center } = await this.selection(
          draft.churchId,
          draft,
          tx
        )
        // Compare the selected labels shown to the person.
        if (
          account.getAccountName() !== draft.accountName ||
          concept.getName() !== draft.financialConceptName ||
          center.getCostCenterName() !== draft.costCenterName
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

export function expenseOperationStatus(operation: McpExpenseOperation) {
  const data = operation.toPrimitives()
  return {
    operationId: data.operationId,
    status: operation.statusAt(new Date()),
    expiresAt: data.expiresAt.toISOString(),
    ...(data.status === McpExpenseOperationStatus.CONFIRMED
      ? {
          receipt: {
            financialRecordId: data.receipt.financialRecordId,
            confirmedAt: data.receipt.confirmedAt.toISOString(),
          },
        }
      : {}),
  }
}
