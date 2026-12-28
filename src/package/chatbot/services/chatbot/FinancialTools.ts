import {
  AccountType,
  ConceptType,
  type IAvailabilityAccountRepository,
  type IFinancialConfigurationRepository,
  type IFinancialConceptRepository,
} from "@/FinanceConfig/domain"
import type { IBankRepository } from "@/Banking/domain"
import { Logger } from "@/Shared/adapter"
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

  const bankId = incomeBankIdForAvailabilityAccount(account)
  return typeof bankId === "string" && bankId.trim().length > 0
    ? incomeMode
    : undefined
}

type IncomeAvailabilityAccount = Pick<
  Awaited<ReturnType<IAvailabilityAccountRepository["many"]>>[number],
  "getChurchId" | "getType" | "getSource"
>

type IncomeBank = {
  getChurchId(): string
  isActive(): boolean
  isConnectedProvider(): boolean
}

export function incomeBankIdForAvailabilityAccount(
  account: Pick<IncomeAvailabilityAccount, "getSource">
): string | undefined {
  const source: unknown = account.getSource()
  if (!source || typeof source !== "object") return undefined
  const bankId = (source as { bankId?: unknown }).bankId
  return typeof bankId === "string" && bankId.trim().length > 0
    ? bankId
    : undefined
}

export function isIncomeAvailabilityAccountEligible(
  account: IncomeAvailabilityAccount,
  bank?: IncomeBank
): boolean {
  const mode = incomeModeForAvailabilityAccount(account)
  if (!mode) return false
  if (account.getType() === AccountType.CASH) return true

  const source: unknown = account.getSource()
  const hasBankId =
    source !== null &&
    typeof source === "object" &&
    Object.hasOwn(source, "bankId")
  const rawBankId = hasBankId
    ? (source as { bankId?: unknown }).bankId
    : undefined
  const bankId = incomeBankIdForAvailabilityAccount(account)

  // A WALLET without a bank source is manual. If it carries source.bankId,
  // the link must be a valid bank owned by this church and not provider-owned.
  if (account.getType() === AccountType.WALLET && !bankId) {
    return (
      !hasBankId ||
      rawBankId === undefined ||
      rawBankId === null ||
      rawBankId === ""
    )
  }

  return Boolean(
    bankId &&
    bank &&
    bank.getChurchId() === account.getChurchId() &&
    bank.isActive() &&
    !bank.isConnectedProvider()
  )
}

export interface TelegramFinancialCatalogs {
  list(
    churchId: string,
    action: TelegramAction,
    step: CatalogStep
  ): Promise<TelegramOption[]>
}

export class FinancialTools implements TelegramFinancialCatalogs {
  private readonly logger = Logger(FinancialTools.name)

  constructor(
    private readonly configuration: IFinancialConfigurationRepository,
    private readonly accounts: IAvailabilityAccountRepository,
    private readonly concepts: IFinancialConceptRepository,
    private readonly banks: Pick<IBankRepository, "all">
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
        const banks = action === "INCOME" ? await this.banks.all(churchId) : []
        const banksById = new Map(
          banks
            .filter((bank) => bank.getChurchId() === churchId)
            .map((bank) => [bank.getBankId(), bank] as const)
        )
        const optionFor = (account: (typeof accounts)[number]) => ({
          id: account.getAvailabilityAccountId(),
          label: account.getAccountName() + " (" + account.getSymbol() + ")",
        })
        if (action === "INCOME") {
          return accounts.flatMap((account) => {
            const incomeMode = incomeModeForAvailabilityAccount(account)
            const bankId = incomeBankIdForAvailabilityAccount(account)
            const bank = bankId ? banksById.get(bankId) : undefined
            if (!isIncomeAvailabilityAccountEligible(account, bank)) {
              this.logger.warn("telegram.income.account_rejected", {
                churchId,
                availabilityAccountId: account.getAvailabilityAccountId(),
                reason: bank?.isConnectedProvider()
                  ? "automatic_provider_credit"
                  : "invalid_or_unowned_bank_link",
              })
              return []
            }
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
