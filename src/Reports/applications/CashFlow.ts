import type { CashFlowFilters, ICashFlowRepository } from "@/Reports/domain"
import { Logger } from "@/Shared/adapter"

export class CashFlow {
  private logger = Logger(CashFlow.name)
  constructor(private readonly repository: ICashFlowRepository) {}

  async execute(filter: CashFlowFilters) {
    this.logger.info("Starting Cash flow Report", filter)

    const report = await this.repository.getCashFlowDirectReport(filter)
    if (
      report.coverage.excludedLegacyMissingSymbolBeforeStart ||
      report.coverage.excludedLegacyMissingSymbolInRange
    ) {
      this.logger.info("Cash flow excluded legacy records without currency", {
        churchId: filter.churchId,
        symbol: filter.symbol,
        ...report.coverage,
      })
    }
    return report
  }
}
