import {
  AccountType,
  ConceptType,
  type IAvailabilityAccountRepository,
  type IFinancialConceptRepository,
} from "@/FinanceConfig/domain"
import { Order, OrderTypes } from "@abejarano/ts-mongodb-criteria"
import { GenericException } from "@/Shared/domain"
import { Logger } from "@/Shared/adapter"

const MAX_OPTIONS = 1000

export class ListMcpIncomeOptions {
  private logger = Logger(ListMcpIncomeOptions.name)

  constructor(
    private readonly accounts: IAvailabilityAccountRepository,
    private readonly concepts: IFinancialConceptRepository
  ) {}

  async execute(churchId: string) {
    const accountFilter = {
      churchId,
      active: true,
      accountType: AccountType.CASH,
    }
    const conceptFilter = { churchId, active: true, type: ConceptType.INCOME }
    this.logger.info("Listing income preparation options", {
      accountFilter,
      conceptFilter,
    })
    const [accounts, concepts] = await Promise.all([
      this.accounts.many(accountFilter, {
        limit: MAX_OPTIONS + 1,
        sort: Order.fromValues("accountName", OrderTypes.ASC),
      }),
      this.concepts.many(conceptFilter, {
        limit: MAX_OPTIONS + 1,
        sort: Order.fromValues("name", OrderTypes.ASC),
      }),
    ])
    if (accounts.length > MAX_OPTIONS || concepts.length > MAX_OPTIONS) {
      throw new GenericException("Income options exceed the supported limit")
    }
    return {
      accounts: accounts.map((account) => ({
        availabilityAccountId: account.getAvailabilityAccountId(),
        name: account.getAccountName(),
        symbol: account.getSymbol(),
      })),
      concepts: concepts.map((concept) => ({
        financialConceptId: concept.getFinancialConceptId(),
        name: concept.getName(),
      })),
    }
  }
}
