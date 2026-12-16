import { CostCenter, CostCenterNotFound } from "../../../Financial/domain"
import type { IFinancialConfigurationRepository } from "@/FinanceConfig/domain"
import type { DatabaseTransactionContext } from "@/Shared/adapter"

export class FindCostCenterByCostCenterId {
  constructor(
    private readonly financialConfigurationRepository: IFinancialConfigurationRepository
  ) {}

  async execute(
    churchId: string,
    costCenterId: string,
    transaction?: DatabaseTransactionContext
  ): Promise<CostCenter> {
    const costCenter =
      await this.financialConfigurationRepository.findCostCenterByCostCenterId(
        costCenterId,
        churchId,
        transaction
      )

    if (!costCenter) {
      throw new CostCenterNotFound()
    }

    return costCenter
  }
}
