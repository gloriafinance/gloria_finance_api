import type { IBankRepository } from "@/Banking/domain"
import type { IStorageService } from "@/Shared/domain"
import type { IFinancialRecordRepository } from "../../domain/interfaces"
import type { McpGrantReference } from "@/SecuritySystem/domain/McpGrant"
import { findManualIncomeBank } from "./ListMcpIncomeOptions"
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
import {
  DatabaseTransaction,
  Logger,
  type DatabaseTransactionContext,
} from "@/Shared/adapter"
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
    private readonly createFinancialRecord: CreateFinancialRecord,
    private readonly banks: Pick<IBankRepository, "one">,
    private readonly records: Pick<IFinancialRecordRepository, "one">,
    private readonly storage: Pick<IStorageService, "deleteFile">,
    private readonly recordRequirement: McpToolRequirement,
    private readonly bankRequirement: McpToolRequirement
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
      bankId,
    } = operation.toPrimitives()
    return {
      ...incomeOperationStatus(operation),
      ...(bankId && { bankReceiptRequired: true }),
      accountName,
      financialConceptName,
      symbol,
      amount,
      date: date.toISOString().slice(0, 10),
      description,
    }
  }

  async confirm(userId: string, operationId: string) {
    return this.confirmWithRequirement(userId, operationId, this.requirement)
  }

  async confirmDelegated(
    reference: McpGrantReference,
    operationId: string,
    allowBank: boolean,
    attachment?: { upload: () => Promise<string>; signal: AbortSignal }
  ) {
    return this.confirmWithRequirement(
      reference.userId,
      operationId,
      this.recordRequirement,
      reference,
      allowBank,
      attachment
    )
  }

  private async confirmWithRequirement(
    userId: string,
    operationId: string,
    requirement: McpToolRequirement,
    reference?: McpGrantReference,
    allowBank = false,
    attachment?: { upload: () => Promise<string>; signal: AbortSignal }
  ): Promise<
    ReturnType<typeof incomeOperationStatus> & { voucherAttached?: boolean }
  > {
    let actor = await this.identity.execute(userId)
    if (reference && actor.churchId !== reference.churchId)
      throw new McpIncomeOperationError("MCP_INCOME_NOT_FOUND")
    const operation = await this.operations.one(
      reference
        ? { operationId, ...reference }
        : {
            operationId,
            userId,
            churchId: actor.churchId,
          }
    )
    if (!operation) throw new McpIncomeOperationError("MCP_INCOME_NOT_FOUND")
    const draft = operation.toPrimitives()
    const filter = {
      operationId,
      userId,
      churchId: draft.churchId,
      grantId: draft.grantId,
      clientId: draft.clientId,
    }
    const readLedgerRecord = () =>
      this.records
        .one({
          churchId: draft.churchId,
          financialRecordId: draft.financialRecordId,
        })
        .catch(() => null)
    const authorize = async () => {
      await this.authorization.authorizeHuman(
        actor,
        reference ?? draft,
        requirement
      )
      if (draft.bankId) {
        if (!reference || !allowBank)
          throw new McpIncomeOperationError("MCP_INCOME_SELECTION_CHANGED")
        await this.authorization.authorizeHuman(
          actor,
          reference,
          this.bankRequirement
        )
      }
    }
    if (reference) await authorize()
    if (operation.statusAt(new Date()) !== McpIncomeOperationStatus.PENDING) {
      const result = incomeOperationStatus(operation)
      if (reference && result.status === McpIncomeOperationStatus.CONFIRMED) {
        const record = await readLedgerRecord()
        return {
          ...result,
          ...(record && { voucherAttached: Boolean(record.getVoucher()) }),
        }
      }
      return result
    }
    if (!reference) await authorize()
    if (draft.bankId && !attachment)
      throw new McpIncomeOperationError("MCP_INCOME_SELECTION_CHANGED")

    // Recheck the exact eligible manual bank before downloading any receipt.
    const selectAccount = async (transaction?: DatabaseTransactionContext) => {
      const account = await this.accounts.one(
        {
          churchId: draft.churchId,
          availabilityAccountId: draft.availabilityAccountId,
          active: true,
          accountType: draft.bankId ? AccountType.BANK : AccountType.CASH,
        },
        { transaction }
      )
      if (
        !account ||
        account.getSymbol() !== draft.symbol ||
        account.getAccountName() !== draft.accountName ||
        (draft.bankId &&
          (await findManualIncomeBank(account, this.banks, transaction)) !==
            draft.bankId)
      )
        throw new McpIncomeOperationError("MCP_INCOME_SELECTION_CHANGED")
      return account
    }
    let voucher: string | undefined
    const removeUpload = async () => {
      if (!voucher) return
      try {
        await this.storage.deleteFile(voucher)
      } catch {
        this.logger.warn("Income receipt cleanup failed")
      }
    }
    if (attachment && reference) {
      await selectAccount()
      try {
        voucher = await attachment.upload()
        if (!voucher)
          throw new McpIncomeOperationError("MCP_INCOME_SELECTION_CHANGED")
        attachment.signal.throwIfAborted()
        actor = await this.identity.execute(userId)
        if (actor.churchId !== reference.churchId)
          throw new McpIncomeOperationError("MCP_INCOME_NOT_FOUND")
        await authorize()
      } catch (error) {
        await removeUpload()
        throw error
      }
    }
    this.logger.info("Confirming received income", {
      channel: reference ? "delegated" : "first-party",
      accountType: draft.bankId ? AccountType.BANK : AccountType.CASH,
    })

    let result: ReturnType<typeof incomeOperationStatus> & {
      voucherAttached?: boolean
    }
    try {
      result = await DatabaseTransaction.run(async (tx) => {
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
        const account = await selectAccount(tx)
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
        if (!concept || concept.getName() !== draft.financialConceptName) {
          throw new McpIncomeOperationError("MCP_INCOME_SELECTION_CHANGED")
        }
        const recorded = await this.createFinancialRecord.execute(
          {
            financialRecordId: draft.financialRecordId,
            churchId: actor.churchId,
            amount: draft.amount,
            date: draft.date,
            description: draft.description,
            ...(voucher && { voucher }),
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
          ...(reference &&
            recorded && { voucherAttached: Boolean(recorded.getVoucher()) }),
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
        result = incomeOperationStatus(observed)
      } else {
        if (
          voucher &&
          observed &&
          (observed.toPrimitives().status ===
            McpIncomeOperationStatus.CANCELLED ||
            (error instanceof DomainException &&
              !(
                error instanceof McpIncomeOperationError &&
                error.name === "MCP_INCOME_OUTCOME_UNKNOWN"
              )))
        )
          await removeUpload()
        // Unknown commit/record state cannot safely authorize deletion.
        if (error instanceof DomainException) throw error
        throw new McpIncomeOperationError("MCP_INCOME_OUTCOME_UNKNOWN")
      }
    }
    if (voucher) {
      if (result.status === McpIncomeOperationStatus.CONFIRMED) {
        const record = await readLedgerRecord()
        if (!record)
          throw new McpIncomeOperationError("MCP_INCOME_OUTCOME_UNKNOWN")
        if (record.getVoucher() !== voucher) await removeUpload()
        result.voucherAttached = Boolean(record.getVoucher())
      } else await removeUpload()
    } else if (
      reference &&
      result.status === McpIncomeOperationStatus.CONFIRMED &&
      result.voucherAttached === undefined
    ) {
      const record = await readLedgerRecord()
      if (record) result.voucherAttached = Boolean(record.getVoucher())
    }
    return result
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
