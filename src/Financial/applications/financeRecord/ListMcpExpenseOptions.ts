import {
  AccountType,
  ConceptType,
  type IAvailabilityAccountRepository,
  type IFinancialConceptRepository,
  type IFinancialConfigurationRepository,
} from "@/FinanceConfig/domain"
import { Order, OrderTypes } from "@abejarano/ts-mongodb-criteria"
import { GenericException } from "@/Shared/domain"
import { Logger } from "@/Shared/adapter"

const MAX_OPTIONS = 1000

export class ListMcpExpenseOptions {
  private logger = Logger(ListMcpExpenseOptions.name)

  constructor(
    private readonly accounts: IAvailabilityAccountRepository,
    private readonly concepts: IFinancialConceptRepository,
    private readonly configuration: IFinancialConfigurationRepository
  ) {}

  async execute(churchId: string) {
    const accountFilter = {
      churchId,
      active: true,
    }
    const conceptFilter = { churchId, active: true, type: ConceptType.OUTGO }
    this.logger.info("Listing expense preparation options", {
      accountFilter,
      conceptFilter,
    })
    const [accounts, centers, concepts] = await Promise.all([
      this.accounts.many(accountFilter, {
        limit: MAX_OPTIONS + 1,
        sort: Order.fromValues("accountName", OrderTypes.ASC),
      }),
      this.configuration.searchCenterCostsByChurchId(churchId),
      this.concepts.many(conceptFilter, {
        limit: MAX_OPTIONS + 1,
        sort: Order.fromValues("name", OrderTypes.ASC),
      }),
    ])
    const eligible = accounts.filter((account) =>
      [AccountType.CASH, AccountType.BANK, AccountType.WALLET].includes(
        account.getType()
      )
    )
    const costCenters = centers.filter(
      (center) =>
        center.getChurchId() === churchId &&
        center.toPrimitives().active === true
    )
    if (
      accounts.length > MAX_OPTIONS ||
      concepts.length > MAX_OPTIONS ||
      costCenters.length > MAX_OPTIONS
    ) {
      throw new GenericException("Expense options exceed the supported limit")
    }
    return {
      accounts: eligible.map((account) => ({
        availabilityAccountId: account.getAvailabilityAccountId(),
        name: account.getAccountName(),
        symbol: account.getSymbol(),
        accountType: account.getType(),
      })),
      costCenters: costCenters.map((center) => ({
        costCenterId: center.getCostCenterId(),
        name: center.getCostCenterName(),
      })),
      concepts: concepts.map((concept) => ({
        financialConceptId: concept.getFinancialConceptId(),
        name: concept.getName(),
      })),
    }
  }
}
