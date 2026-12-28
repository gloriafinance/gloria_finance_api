import { GenericException } from "@/Shared/domain"
import type { DatabaseTransactionContext } from "@/Shared/adapter"
import { Logger } from "@/Shared/adapter"
import type { IFinancialConceptRepository } from "@/FinanceConfig/domain"

export class FindFinancialConceptByChurchIdAndFinancialConceptId {
  private logger = Logger("FindFinancialConceptByChurchIdAndFinancialConceptId")

  constructor(
    private readonly financialConceptRepository: IFinancialConceptRepository
  ) {}

  async execute(
    churchId: string,
    financialConceptId: string,
    transaction?: DatabaseTransactionContext
  ) {
    this.logger.info(`FindFinancialConceptByChurchIdAndFinancialConceptId`, {
      churchId,
      financialConceptId,
    })

    const filter = {
      churchId,
      financialConceptId,
      active: true,
    }
    const financialConcept = transaction
      ? await this.financialConceptRepository.one(filter, { transaction })
      : await this.financialConceptRepository.one(filter)

    if (!financialConcept) {
      this.logger.error(`Financial concept not found`)
      throw new GenericException("Financial concept not found")
    }

    return financialConcept
  }
}
