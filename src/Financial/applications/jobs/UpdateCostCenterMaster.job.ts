import type { IFinancialConfigurationRepository } from "@/FinanceConfig/domain"
import type { ICostCenterMasterRepository } from "../../domain/interfaces"

import { CostCenter } from "../../domain"
import type { IJob } from "@/package/queue/domain"
import { Logger } from "@/Shared/adapter"

export type UpdateCostCenterMasterJobRequest = {
  churchId: string
  costCenterId: string
  amount: number
  operation?: "add" | "subtract"
  availabilityAccount: {
    availabilityAccountId: string
    accountName: string
    accountType: string
    symbol: string
  }
  financialRecordId?: string
  period?: { year: number; month: number }
}

export class UpdateCostCenterMasterJob implements IJob {
  private logger = Logger("UpdateCostCenterMaster")

  constructor(
    private readonly financialConfigurationRepository: IFinancialConfigurationRepository,
    private readonly costCenterMasterRepository: ICostCenterMasterRepository
  ) {}

  async handle(args: UpdateCostCenterMasterJobRequest) {
    const { churchId, costCenterId, amount, operation, availabilityAccount } =
      args

    this.logger.info(`UpdateCostCenterMaster`, {
      jobName: UpdateCostCenterMasterJob.name,
      churchId,
      costCenterId,
      amount,
    })

    const costCenter: CostCenter =
      (await this.financialConfigurationRepository.findCostCenterByCostCenterId(
        costCenterId,
        churchId
      ))!

    await this.costCenterMasterRepository.applyMovement({
      costCenter,
      availabilityAccount,
      churchId,
      costCenterId,
      amount,
      operation,
      period: args.period ?? {
        year: new Date().getFullYear(),
        month: new Date().getMonth() + 1,
      },
      financialRecordId: args.financialRecordId,
    })

    this.logger.info(`UpdateCostCenterMaster finish`, {
      jobName: UpdateCostCenterMasterJob.name,
      churchId,
      costCenterId,
      amount,
      operation,
    })
  }
}
