import {
  AccountType,
  ConceptType,
  type IAvailabilityAccountRepository,
  type IFinancialConceptRepository,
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
  McpIncomeOperation,
  McpIncomeOperationStatus,
} from "../../domain/McpIncomeOperation"
import { McpIncomeOperationError } from "../../domain/exceptions/McpIncomeOperationError"
import type { IMcpIncomeOperationRepository } from "../../domain/interfaces/McpIncomeOperationRepository.interface"
import type { CreateFinancialRecord } from "./CreateFinancialRecord"
import { incomeOperationStatus } from "./GetMcpIncomeOperationStatus"

export class ManageMcpIncomeOperation {
  private logger = Logger(ManageMcpIncomeOperation.name)

  constructor(
    private readonly operations: IMcpIncomeOperationRepository,
    private readonly identity: ResolveMcpIdentity,
    private readonly authorization: AuthorizeMcpTool,
    private readonly requirement: McpToolRequirement,
    private readonly accounts: IAvailabilityAccountRepository,
    private readonly concepts: IFinancialConceptRepository,
    private readonly createFinancialRecord: CreateFinancialRecord
  ) {}

  private async owned(
    userId: string,
    operationId: string
  ): Promise<McpIncomeOperation> {
    const identity = await this.identity.execute(userId)
    const operation = await this.operations.one({
      operationId,
      userId,
      churchId: identity.churchId,
    })
    if (!operation) throw new McpIncomeOperationError("MCP_INCOME_NOT_FOUND")
    return operation
  }

  async preview(userId: string, operationId: string) {
    const operation = await this.owned(userId, operationId)
    const {
      accountName,
      financialConceptName,
      symbol,
      amount,
      date,
      description,
    } = operation.toPrimitives()
    return {
      ...incomeOperationStatus(operation),
      accountName,
      financialConceptName,
      symbol,
      amount,
      date: date.toISOString().slice(0, 10),
      description,
    }
  }

  async confirm(userId: string, operationId: string) {
    // The session supplies userId. The immutable operation supplies the grant,
    // client and church. The fresh admission resolves the current user/church.
    const operation = await this.operations.one({ operationId, userId })
    if (!operation) throw new McpIncomeOperationError("MCP_INCOME_NOT_FOUND")
    const draft = operation.toPrimitives()
    const filter = {
      operationId,
      userId,
      churchId: draft.churchId,
      grantId: draft.grantId,
      clientId: draft.clientId,
    }
    if (operation.statusAt(new Date()) !== McpIncomeOperationStatus.PENDING) {
      // Terminal replays and receipts belong to the person's current church,
      // even if the originating app has since been disconnected.
      const identity = await this.identity.execute(userId)
      if (identity.churchId !== draft.churchId)
        throw new McpIncomeOperationError("MCP_INCOME_NOT_FOUND")
      return incomeOperationStatus(operation)
    }
    const actor = await this.authorization.authorizeHuman(
      draft,
      this.requirement
    )
    this.logger.info("Confirming received CASH income", {
      operationId,
      churchId: actor.churchId,
      amount: draft.amount,
      symbol: draft.symbol,
      date: draft.date,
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
            current.statusAt(confirmedAt) === McpIncomeOperationStatus.PENDING
          )
            throw new McpIncomeOperationError("MCP_INCOME_OUTCOME_UNKNOWN")
          return incomeOperationStatus(current)
        }
        const account = await this.accounts.one(
          {
            churchId: draft.churchId,
            availabilityAccountId: draft.availabilityAccountId,
            active: true,
            accountType: AccountType.CASH,
          },
          { transaction: tx }
        )
        const concept = await this.concepts.one(
          {
            churchId: draft.churchId,
            financialConceptId: draft.financialConceptId,
            active: true,
            type: ConceptType.INCOME,
          },
          { transaction: tx }
        )
        // Compare the material contents shown to the person, not the
        // ownership/type predicates already guaranteed by the lookup.
        if (
          !account ||
          !concept ||
          account.getSymbol() !== draft.symbol ||
          account.getAccountName() !== draft.accountName ||
          concept.getName() !== draft.financialConceptName
        ) {
          throw new McpIncomeOperationError("MCP_INCOME_SELECTION_CHANGED")
        }
        await this.createFinancialRecord.execute(
          {
            financialRecordId: draft.financialRecordId,
            churchId: actor.churchId,
            amount: draft.amount,
            date: draft.date,
            description: draft.description,
            financialRecordType: FinancialRecordType.INCOME,
            source: FinancialRecordSource.MANUAL,
            status: FinancialRecordStatus.CLEARED,
            financialConcept: concept,
            availabilityAccount: account,
            createdBy: actor.name,
          },
          tx
        )
        return {
          operationId,
          status: McpIncomeOperationStatus.CONFIRMED,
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
        observed?.toPrimitives().status === McpIncomeOperationStatus.CONFIRMED
      ) {
        return incomeOperationStatus(observed)
      }
      if (error instanceof DomainException) throw error
      throw new McpIncomeOperationError("MCP_INCOME_OUTCOME_UNKNOWN")
    }
  }

  async cancel(userId: string, operationId: string) {
    const operation = await this.owned(userId, operationId)
    const draft = operation.toPrimitives()
    if (operation.statusAt(new Date()) !== McpIncomeOperationStatus.PENDING)
      return incomeOperationStatus(operation)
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
      current.statusAt(new Date()) === McpIncomeOperationStatus.PENDING
    )
      throw new McpIncomeOperationError("MCP_INCOME_OUTCOME_UNKNOWN")
    return incomeOperationStatus(current)
  }
}
