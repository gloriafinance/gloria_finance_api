import { GenericException } from "@/Shared/domain"
import { Logger, type DatabaseTransactionContext } from "@/Shared/adapter"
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

    const financialConcept = await this.financialConceptRepository.one(
      {
        churchId,
        financialConceptId,
        active: true,
      },
      { transaction }
    )

    if (!financialConcept) {
      this.logger.error(`Financial concept not found`)
      throw new GenericException("Financial concept not found")
    }

    return financialConcept
  }
}
