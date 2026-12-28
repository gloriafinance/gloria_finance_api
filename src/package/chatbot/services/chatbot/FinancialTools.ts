import {
  AccountType,
  ConceptType,
  type IAvailabilityAccountRepository,
  type IFinancialConfigurationRepository,
  type IFinancialConceptRepository,
} from "@/FinanceConfig/domain"
import type {
  CatalogStep,
  TelegramAction,
  TelegramOption,
} from "../../types/TelegramFlow.type"

import type { AssistanceIncomeMode } from "../AssistanceContract"

export function incomeModeForAccount(
  type: AccountType
): AssistanceIncomeMode | undefined {
  switch (type) {
    case AccountType.CASH:
      return "CASH"
    case AccountType.BANK:
    case AccountType.WALLET:
      return "BANK"
    default:
      return undefined
  }
}

export function incomeModeForAvailabilityAccount(
  account: Pick<
    Awaited<ReturnType<IAvailabilityAccountRepository["many"]>>[number],
    "getType" | "getSource"
  >
): AssistanceIncomeMode | undefined {
  const type = account.getType()
  const incomeMode = incomeModeForAccount(type)
  if (incomeMode !== "BANK" || type !== AccountType.BANK) {
    return incomeMode
  }

  const source: unknown = account.getSource()
  const bankId =
    source && typeof source === "object"
      ? (source as { bankId?: unknown }).bankId
      : undefined
  return typeof bankId === "string" && bankId.trim().length > 0
    ? incomeMode
    : undefined
}

export interface TelegramFinancialCatalogs {
  list(
    churchId: string,
    action: TelegramAction,
    step: CatalogStep
  ): Promise<TelegramOption[]>
}

export class FinancialTools implements TelegramFinancialCatalogs {
  constructor(
    private readonly configuration: IFinancialConfigurationRepository,
    private readonly accounts: IAvailabilityAccountRepository,
    private readonly concepts: IFinancialConceptRepository
  ) {}

  async list(
    churchId: string,
    action: TelegramAction,
    step: CatalogStep
  ): Promise<TelegramOption[]> {
    switch (step) {
      case "COST_CENTER":
        // Cost centers are stored without an active filter in the query.
        return (await this.configuration.searchCenterCostsByChurchId(churchId))
          .filter((center) => center.toPrimitives().active === true)
          .map((center) => ({
            id: center.getCostCenterId(),
            label: center.getCostCenterName(),
          }))
      case "AVAILABILITY_ACCOUNT": {
        const accounts = await this.accounts.many({ churchId, active: true })
        const optionFor = (account: (typeof accounts)[number]) => ({
          id: account.getAvailabilityAccountId(),
          label: account.getAccountName() + " (" + account.getSymbol() + ")",
        })
        if (action === "INCOME") {
          return accounts.flatMap((account) => {
            const incomeMode = incomeModeForAvailabilityAccount(account)
            return incomeMode ? [{ ...optionFor(account), incomeMode }] : []
          })
        }
        // Investment accounts hold balances that cannot fund a purchase or expense.
        return accounts
          .filter((account) => account.getType() !== AccountType.INVESTMENT)
          .map(optionFor)
      }
      case "FINANCIAL_CONCEPT": {
        const type =
          action === "INCOME"
            ? ConceptType.INCOME
            : action === "EXPENSE"
              ? ConceptType.OUTGO
              : ConceptType.PURCHASE
        return (
          await this.concepts.search({ churchId, active: true, type })
        ).map((concept) => ({
          id: concept.getFinancialConceptId(),
          label: concept.getName(),
          description: concept.getDescription(),
        }))
      }
    }
  }
}
