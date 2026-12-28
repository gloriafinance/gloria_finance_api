import { CostCenterNotFound } from "@/Financial/domain"
import type { ICostCenterMasterRepository } from "@/Financial/domain/interfaces"
import type { IFinancialConfigurationRepository } from "@/FinanceConfig/domain"
import type { DatabaseTransactionContext } from "@/Shared/adapter"

export type UpdateCostCenterMasterRequest = {
  churchId: string
  costCenterId: string
  amount: number
  operation?: "add" | "subtract"
  symbol: string
  period: { year: number; month: number }
  lastMove: Date
}

export class UpdateCostCenterMaster {
  constructor(
    private readonly financialConfigurationRepository: IFinancialConfigurationRepository,
    private readonly costCenterMasterRepository: ICostCenterMasterRepository
  ) {}

  async execute(
    args: UpdateCostCenterMasterRequest,
    transaction: DatabaseTransactionContext
  ): Promise<void> {
    const costCenter =
      await this.financialConfigurationRepository.findCostCenterByCostCenterId(
        args.costCenterId,
        args.churchId,
        transaction
      )

    if (
      !costCenter ||
      costCenter.getChurchId() !== args.churchId ||
      costCenter.getCostCenterId() !== args.costCenterId
    ) {
      throw new CostCenterNotFound()
    }

    await this.costCenterMasterRepository.incrementTotal(
      {
        churchId: costCenter.getChurchId(),
        costCenterId: costCenter.getCostCenterId(),
        costCenterName: costCenter.getCostCenterName(),
        symbol: args.symbol,
        amount: Number(args.amount),
        operation: args.operation ?? "add",
        period: args.period,
        lastMove: args.lastMove,
      },
      transaction
    )
  }
}
