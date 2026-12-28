import {
  AccountType,
  ConceptType,
  type IAvailabilityAccountRepository,
  type IFinancialConceptRepository,
  type IFinancialConfigurationRepository,
} from "@/FinanceConfig/domain"
import type { FinancialMonthValidator } from "@/ConsolidatedFinancial/applications/FinancialMonthValidator"
import type { McpGrantReference } from "@/SecuritySystem/domain/McpGrant"
import { Logger } from "@/Shared/adapter"
import { GenericException } from "@/Shared/domain"
import { McpExpenseOperation } from "../../domain/McpExpenseOperation"
import type { IMcpExpenseOperationRepository } from "../../domain/interfaces/McpExpenseOperationRepository.interface"

export type PrepareMcpExpenseRequest = {
  availabilityAccountId: string
  financialConceptId: string
  costCenterId: string
  symbol: string
  amount: number
  date: Date
  description?: string
}

export class PrepareMcpExpense {
  private logger = Logger(PrepareMcpExpense.name)

  constructor(
    private readonly accounts: IAvailabilityAccountRepository,
    private readonly concepts: IFinancialConceptRepository,
    private readonly configuration: IFinancialConfigurationRepository,
    private readonly financialMonth: FinancialMonthValidator,
    private readonly operations: Pick<IMcpExpenseOperationRepository, "create">
  ) {}

  async execute(
    reference: McpGrantReference,
    request: PrepareMcpExpenseRequest
  ): Promise<McpExpenseOperation> {
    const now = new Date()
    const today = new Date(now.toISOString().slice(0, 10))
    if (request.date > today) {
      throw new GenericException("Paid expense cannot have a future date")
    }

    const { churchId } = reference
    const accountFilter = {
      churchId,
      availabilityAccountId: request.availabilityAccountId,
      active: true,
    }
    const conceptFilter = {
      churchId,
      financialConceptId: request.financialConceptId,
      active: true,
      type: ConceptType.OUTGO,
    }
    this.logger.info("Preparing paid expense", {
      accountFilter,
      conceptFilter,
      costCenterId: request.costCenterId,
    })
    const [account, concept, center] = await Promise.all([
      this.accounts.one(accountFilter),
      this.concepts.one(conceptFilter),
      this.configuration.findCostCenterByCostCenterId(
        request.costCenterId,
        churchId
      ),
    ])
    if (
      !account ||
      !concept ||
      !center ||
      ![AccountType.CASH, AccountType.BANK, AccountType.WALLET].includes(
        account.getType()
      ) ||
      center.getChurchId() !== churchId ||
      center.toPrimitives().active !== true
    ) {
      throw new GenericException("Expense selection is unavailable")
    }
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

    const operation = McpExpenseOperation.create(
      reference,
      {
        ...request,
        symbol,
        accountName: account.getAccountName(),
        accountType: account.getType(),
        costCenterName: center.getCostCenterName(),
        financialConceptName: concept.getName(),
      },
      now
    )
    await this.operations.create(operation)
    this.logger.info("Expense operation prepared", {
      operationId: operation.toPrimitives().operationId,
    })
    return operation
  }
}
