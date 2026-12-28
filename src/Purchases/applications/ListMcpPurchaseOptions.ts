import {
  AccountType,
  ConceptType,
  type IAvailabilityAccountRepository,
  type IFinancialConceptRepository,
  type IFinancialConfigurationRepository,
} from "@/FinanceConfig/domain"
import { Order, OrderTypes } from "@abejarano/ts-mongodb-criteria"
import { GenericException } from "@/Shared/domain"

const MAX_OPTIONS = 1000

export class ListMcpPurchaseOptions {
  constructor(
    private accounts: IAvailabilityAccountRepository,
    private concepts: IFinancialConceptRepository,
    private configuration: IFinancialConfigurationRepository
  ) {}

  async execute(churchId: string) {
    const [accounts, concepts, centers] = await Promise.all([
      this.accounts.many(
        { churchId, active: true },
        {
          limit: MAX_OPTIONS + 1,
          sort: Order.fromValues("accountName", OrderTypes.ASC),
        }
      ),
      this.concepts.many(
        { churchId, active: true, type: ConceptType.PURCHASE },
        {
          limit: MAX_OPTIONS + 1,
          sort: Order.fromValues("name", OrderTypes.ASC),
        }
      ),
      this.configuration.searchCenterCostsByChurchId(churchId),
    ])
    if (
      [accounts, concepts, centers].some(
        (values) => values.length > MAX_OPTIONS
      )
    )
      throw new GenericException("Purchase options exceed the supported limit")
    return {
      accounts: accounts
        .filter((a) => a.getType() !== AccountType.INVESTMENT)
        .map((a) => ({
          availabilityAccountId: a.getAvailabilityAccountId(),
          name: a.getAccountName(),
          symbol: a.getSymbol(),
          accountType: a.getType(),
        })),
      concepts: concepts.map((c) => ({
        financialConceptId: c.getFinancialConceptId(),
        name: c.getName(),
      })),
      costCenters: centers
        .filter((c) => c.toPrimitives().active === true)
        .map((c) => ({
          costCenterId: c.getCostCenterId(),
          name: c.getCostCenterName(),
        })),
    }
  }
}
