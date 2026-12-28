import type {
  IAvailabilityAccountMasterRepository,
  ICostCenterMasterRepository,
  IFinancialRecordRepository,
} from "@/Financial/domain/interfaces"
import type { IChurchRepository } from "@/Church/domain"
import { FindChurchById } from "@/Church/applications"
import type { BaseReportRequest } from "../domain"
import type {
  IncomeStatementCategoryBreakdown,
  IncomeStatementResponse,
  IncomeStatementSymbolBreakdown,
  IncomeStatementSymbolSummary,
} from "@/Reports/domain"
import { Logger } from "@/Shared/adapter/CustomLogger"
import { StatementCategory } from "@/Financial/domain"
import { GenericException } from "@/Shared/domain"
import { requireFinancialCurrencySymbol } from "@/Financial/domain/FinancialCurrencySymbol"

export class IncomeStatement {
  private logger = Logger("IncomeStatement")

  constructor(
    private readonly financialRecordRepository: IFinancialRecordRepository,
    private readonly costCenterMasterRepository: ICostCenterMasterRepository,
    private readonly availabilityAccountMasterRepository: IAvailabilityAccountMasterRepository,
    private readonly churchRepository: IChurchRepository
  ) {}

  async execute(params: BaseReportRequest): Promise<IncomeStatementResponse> {
    if (
      typeof params.churchId !== "string" ||
      !params.churchId ||
      params.churchId.trim() !== params.churchId ||
      !Number.isInteger(params.year) ||
      params.year < 1000 ||
      params.year > 9999 ||
      (params.month !== undefined &&
        (!Number.isInteger(params.month) ||
          params.month < 1 ||
          params.month > 12))
    ) {
      throw new GenericException("Invalid income statement church or period")
    }
    const periodFilter = {
      churchId: params.churchId,
      year: params.year,
      ...(params.month !== undefined ? { month: params.month } : {}),
    }
    this.logger.info("Starting the Income Statement Report")

    const church = await new FindChurchById(this.churchRepository).execute(
      params.churchId
    )
    if (church.getChurchId() !== params.churchId) {
      throw new GenericException("Invalid income statement church")
    }

    const availableAccounts =
      await this.availabilityAccountMasterRepository.many(periodFilter)

    this.logger.info(`Calculating the total assets`)
    const availabilitySymbolTotals = new Map<
      string,
      { total: number; income: number; expenses: number }
    >()

    for (const availableAccount of availableAccounts) {
      const master = availableAccount.toPrimitives()
      assertMasterPeriod(master, params)
      const symbol = requireFinancialCurrencySymbol(
        master.availabilityAccount.symbol
      )
      const current = availabilitySymbolTotals.get(symbol) ?? {
        total: 0,
        income: 0,
        expenses: 0,
      }

      current.total = financialTotal(
        current.total + availableAccount.getBalance()
      )
      current.income = financialTotal(
        current.income + financialTotal(availableAccount.getIncome())
      )
      current.expenses = financialTotal(
        current.expenses + financialTotal(availableAccount.getExpenses())
      )
      availabilitySymbolTotals.set(symbol, current)
    }

    const costCenters = await this.costCenterMasterRepository.many(periodFilter)

    this.logger.info(`Calculating the total liabilities`)
    const costCenterSymbolTotals = new Map<string, number>()
    for (const costCenter of costCenters) {
      const master = costCenter.toPrimitives()
      assertMasterPeriod(master, params)
      const symbol = requireFinancialCurrencySymbol(master.symbol)
      const current = costCenterSymbolTotals.get(symbol) ?? 0
      costCenterSymbolTotals.set(
        symbol,
        financialTotal(current + financialTotal(costCenter.getTotal()))
      )
    }

    const statementByCategory =
      await this.financialRecordRepository.fetchStatementCategories(
        periodFilter
      )

    const orderedCategories: StatementCategory[] = [
      StatementCategory.REVENUE,
      StatementCategory.COGS,
      StatementCategory.OPEX,
      StatementCategory.MINISTRY_TRANSFERS,
      StatementCategory.CAPEX,
      StatementCategory.OTHER,
    ]

    const symbolCategoryBreakdowns = new Map<
      string,
      Map<
        StatementCategory,
        IncomeStatementCategoryBreakdown & { reversal: number }
      >
    >()
    const symbolTotalsMap = new Map<
      string,
      { income: number; expenses: number; reversal: number }
    >()

    for (const summary of statementByCategory) {
      const summaryReversal = financialTotal(summary.reversal)
      const summaryIncome = financialTotal(summary.income) - summaryReversal
      const summaryExpenses = financialTotal(summary.expenses)

      const symbol = requireFinancialCurrencySymbol(summary.symbol)
      const symbolBreakdown = symbolCategoryBreakdowns.get(symbol) ?? new Map()
      const symbolCategory = symbolBreakdown.get(summary.category) ?? {
        category: summary.category,
        income: 0,
        expenses: 0,
        net: 0,
        reversal: 0,
      }

      symbolCategory.income = financialTotal(
        symbolCategory.income + summaryIncome
      )
      symbolCategory.expenses = financialTotal(
        symbolCategory.expenses + summaryExpenses
      )
      symbolCategory.reversal = financialTotal(
        symbolCategory.reversal + summaryReversal
      )
      symbolCategory.net = financialTotal(
        symbolCategory.income - symbolCategory.expenses
      )
      symbolBreakdown.set(summary.category, symbolCategory)
      symbolCategoryBreakdowns.set(symbol, symbolBreakdown)

      const symbolTotals = symbolTotalsMap.get(symbol) ?? {
        income: 0,
        expenses: 0,
        reversal: 0,
      }

      symbolTotals.income = financialTotal(symbolTotals.income + summaryIncome)
      symbolTotals.expenses = financialTotal(
        symbolTotals.expenses + summaryExpenses
      )
      symbolTotals.reversal = financialTotal(
        symbolTotals.reversal + summaryReversal
      )
      symbolTotalsMap.set(symbol, symbolTotals)
    }

    const isDefined = <T>(value: T | undefined): value is T =>
      value !== undefined

    const breakdown: IncomeStatementSymbolBreakdown[] = Array.from(
      symbolCategoryBreakdowns.entries()
    ).map(([symbol, symbolMap]) => {
      const categories: IncomeStatementCategoryBreakdown[] = [
        ...orderedCategories
          .map((category) => symbolMap.get(category))
          .filter(isDefined)
          .map(({ category, income, expenses, net }) => ({
            category,
            income,
            expenses,
            net,
          })),
        ...Array.from(symbolMap.entries())
          .filter(([category]) => !orderedCategories.includes(category))
          .map(([, value]) => ({
            category: value.category,
            income: value.income,
            expenses: value.expenses,
            net: value.net,
          })),
      ]

      return {
        symbol,
        breakdown: categories,
      }
    })

    const summary: IncomeStatementSymbolSummary[] = Array.from(
      symbolTotalsMap.entries()
    ).map(([symbol, totals]) => {
      const income = totals.income
      const expenses = totals.expenses
      const net = financialTotal(income - expenses)

      return {
        symbol,
        summary: {
          revenue: income,
          cogs: 0,
          grossProfit: net,
          operatingExpenses: expenses,
          operatingIncome: net,
          capitalExpenditures: 0,
          otherIncome: 0,
          otherExpenses: 0,
          otherNet: 0,
          reversalAdjustments: totals.reversal,
          totalIncome: income,
          totalExpenses: expenses,
          netIncome: net,
        },
      }
    })

    const availabilitySymbolTotalsList = Array.from(
      availabilitySymbolTotals.entries()
    ).map(([symbol, totals]) => ({
      symbol,
      total: totals.total,
      income: totals.income,
      expenses: totals.expenses,
    }))

    return {
      period: {
        year: params.year,
        month: params.month,
      },
      summary,
      breakdown,
      cashFlowSnapshot: {
        availabilityAccounts: {
          accounts: availableAccounts,
          totals: availabilitySymbolTotalsList,
        },
        costCenters: {
          costCenters: costCenters,
          totals: Array.from(costCenterSymbolTotals.entries()).map(
            ([symbol, total]) => ({ symbol, total })
          ),
        },
      },
    }
  }
}

// Mongo equality can match array fields. Reject ambiguous master ownership
// or periods after hydration, before returning any period totals.
function assertMasterPeriod(
  master: { churchId: string; year: number; month: number },
  params: BaseReportRequest
): void {
  if (
    master.churchId !== params.churchId ||
    master.year !== params.year ||
    !Number.isInteger(master.month) ||
    master.month < 1 ||
    master.month > 12 ||
    (params.month !== undefined && master.month !== params.month)
  ) {
    throw new GenericException("Invalid income statement master period")
  }
}

function financialTotal(value: number): number {
  if (!Number.isFinite(value)) {
    throw new GenericException("Invalid financial amount in income statement")
  }
  return value
}
