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
        return (await this.configuration.searchCenterCostsByChurchId(churchId))
          .filter(
            (center) =>
              center.getChurchId() === churchId &&
              center.toPrimitives().active === true
          )
          .map((center) => ({
            id: center.getCostCenterId(),
            label: center.getCostCenterName(),
          }))
      case "AVAILABILITY_ACCOUNT":
        return (await this.accounts.many({ churchId, active: true }))
          .filter(
            (account) =>
              account.getChurchId() === churchId &&
              account.toPrimitives().active === true &&
              account.getType() !== AccountType.INVESTMENT
          )
          .map((account) => ({
            id: account.getAvailabilityAccountId(),
            label: account.getAccountName() + " (" + account.getSymbol() + ")",
          }))
      case "FINANCIAL_CONCEPT": {
        const type =
          action === "REGISTER_INCOME"
            ? ConceptType.INCOME
            : action === "REGISTER_EXPENSE"
              ? ConceptType.OUTGO
              : ConceptType.PURCHASE
        return (await this.concepts.search({ churchId, active: true, type }))
          .filter(
            (concept) =>
              concept.getChurchId() === churchId &&
              !concept.isDisable() &&
              concept.getType() === type
          )
          .map((concept) => ({
            id: concept.getFinancialConceptId(),
            label: concept.getName(),
          }))
      }
    }
  }
}
