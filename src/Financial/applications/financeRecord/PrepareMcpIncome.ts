import type { IBankRepository } from "@/Banking/domain"
import { findManualIncomeBank } from "./ListMcpIncomeOptions"
import {
  AccountType,
  ConceptType,
  type IAvailabilityAccountRepository,
  type IFinancialConceptRepository,
} from "@/FinanceConfig/domain"
import type { FinancialMonthValidator } from "@/ConsolidatedFinancial/applications/FinancialMonthValidator"
import type { McpGrantReference } from "@/SecuritySystem/domain/McpGrant"
import { Logger } from "@/Shared/adapter"
import { GenericException } from "@/Shared/domain"
import { McpIncomeOperation } from "../../domain/McpIncomeOperation"
import type { IMcpIncomeOperationRepository } from "../../domain/interfaces/McpIncomeOperationRepository.interface"

export type PrepareMcpIncomeRequest = {
  availabilityAccountId: string
  financialConceptId: string
  symbol: string
  amount: number
  date: Date
  description?: string
}

export class PrepareMcpIncome {
  private logger = Logger(PrepareMcpIncome.name)

  constructor(
    private readonly accounts: IAvailabilityAccountRepository,
    private readonly concepts: IFinancialConceptRepository,
    private readonly financialMonth: FinancialMonthValidator,
    private readonly operations: Pick<IMcpIncomeOperationRepository, "create">,
    private readonly banks: Pick<IBankRepository, "one">
  ) {}

  async execute(
    reference: McpGrantReference,
    request: PrepareMcpIncomeRequest,
    allowBank = false
  ): Promise<McpIncomeOperation> {
    const now = new Date()
    const today = new Date(now.toISOString().slice(0, 10))
    if (request.date > today) {
      throw new GenericException("Received income cannot have a future date")
    }

    const { churchId } = reference
    const accountFilter = {
      churchId,
      availabilityAccountId: request.availabilityAccountId,
      active: true,
      ...(!allowBank && { accountType: AccountType.CASH }),
    }
    const conceptFilter = {
      churchId,
      financialConceptId: request.financialConceptId,
      active: true,
      type: ConceptType.INCOME,
    }
    this.logger.info("Preparing received income")
    const [account, concept] = await Promise.all([
      this.accounts.one(accountFilter),
      this.concepts.one(conceptFilter),
    ])
    if (!account || !concept) {
      throw new GenericException("Income selection is unavailable")
    }
    const bankId =
      account.getType() === AccountType.BANK && allowBank
        ? await findManualIncomeBank(account, this.banks)
        : undefined
    if (account.getType() !== AccountType.CASH && !bankId)
      throw new GenericException("Income account is unavailable")
    const symbol = account.getSymbol()
    if (symbol !== request.symbol) {
      throw new GenericException(
        "Selected account does not match the requested currency"
      )
    }

    // Early user feedback only. CreateFinancialRecord will check the accounting
    // month again at the later confirmation inside the ledger transaction.
    await this.financialMonth.validate({
      churchId,
      year: request.date.getUTCFullYear(),
      month: request.date.getUTCMonth() + 1,
    })

    const operation = McpIncomeOperation.create(
      reference,
      {
        ...request,
        ...(bankId && { bankId }),
        symbol,
        accountName: account.getAccountName(),
        financialConceptName: concept.getName(),
      },
      now
    )
    await this.operations.create(operation)
    this.logger.info("Income operation prepared", {
      accountType: account.getType(),
    })
    return operation
  }
}
