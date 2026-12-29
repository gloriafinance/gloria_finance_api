import type { IBankRepository } from "@/Banking/domain"
import type { DatabaseTransactionContext } from "@/Shared/adapter"
import {
  AccountType,
  type AvailabilityAccount,
  ConceptType,
  type IAvailabilityAccountRepository,
  type IFinancialConceptRepository,
} from "@/FinanceConfig/domain"
import { Order, OrderTypes } from "@abejarano/ts-mongodb-criteria"
import { GenericException } from "@/Shared/domain"
import { Logger } from "@/Shared/adapter"

const MAX_OPTIONS = 1000

// A manually recorded bank receipt is not an integrated provider payment.
export async function findManualIncomeBank(
  account: AvailabilityAccount,
  banks: Pick<IBankRepository, "one">,
  transaction?: DatabaseTransactionContext
) {
  if (account.getType() !== AccountType.BANK) return undefined
  const bankId = account.getSource()?.bankId
  if (typeof bankId !== "string" || !bankId) return undefined
  const bank = await banks.one(
    { churchId: account.getChurchId(), bankId },
    { transaction }
  )
  return bank?.isActive() && !bank.isConnectedProvider() ? bankId : undefined
}

export class ListMcpIncomeOptions {
  private logger = Logger(ListMcpIncomeOptions.name)

  constructor(
    private readonly accounts: IAvailabilityAccountRepository,
    private readonly concepts: IFinancialConceptRepository,
    private readonly banks: Pick<IBankRepository, "one">
  ) {}

  async execute(churchId: string, allowBank = false) {
    const accountFilter = {
      churchId,
      active: true,
      accountType: AccountType.CASH,
    }
    const conceptFilter = { churchId, active: true, type: ConceptType.INCOME }
    this.logger.info("Listing income preparation options", {
      allowBank,
    })
    const [cashAccounts, concepts, bankAccounts] = await Promise.all([
      this.accounts.many(accountFilter, {
        limit: MAX_OPTIONS + 1,
        sort: Order.fromValues("accountName", OrderTypes.ASC),
      }),
      this.concepts.many(conceptFilter, {
        limit: MAX_OPTIONS + 1,
        sort: Order.fromValues("name", OrderTypes.ASC),
      }),
      allowBank
        ? this.accounts.many(
            { churchId, active: true, accountType: AccountType.BANK },
            {
              limit: MAX_OPTIONS + 1,
              sort: Order.fromValues("accountName", OrderTypes.ASC),
            }
          )
        : Promise.resolve([]),
    ])
    if (
      cashAccounts.length + bankAccounts.length > MAX_OPTIONS ||
      concepts.length > MAX_OPTIONS
    ) {
      throw new GenericException("Income options exceed the supported limit")
    }
    const eligibleBanks = await Promise.all(
      bankAccounts.map(async (account) =>
        (await findManualIncomeBank(account, this.banks)) ? account : undefined
      )
    )
    const accounts = [
      ...cashAccounts,
      ...eligibleBanks.filter((account) => account !== undefined),
    ]
    return {
      accounts: accounts.map((account) => ({
        availabilityAccountId: account.getAvailabilityAccountId(),
        name: account.getAccountName(),
        symbol: account.getSymbol(),
        accountType: account.getType(),
      })),
      concepts: concepts.map((concept) => ({
        financialConceptId: concept.getFinancialConceptId(),
        name: concept.getName(),
      })),
    }
  }
}
