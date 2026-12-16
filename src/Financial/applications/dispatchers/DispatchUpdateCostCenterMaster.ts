import { Logger } from "@/Shared/adapter"
import { type IQueueService, QueueName } from "@/package/queue/domain"
import { buildFinancialEffectJobId } from "@/Financial/domain"
import type { UpdateCostCenterMasterJobRequest } from "@/Financial/applications"

export class DispatchUpdateCostCenterMaster {
  private logger = Logger(DispatchUpdateCostCenterMaster.name)

  constructor(private readonly queueService: IQueueService) {}

  async execute(args: UpdateCostCenterMasterJobRequest): Promise<void> {
    this.logger.info(`DispatchUpdateCostCenterMaster`, args)

    await this.queueService.dispatchConfirmed<UpdateCostCenterMasterJobRequest>(
      QueueName.UpdateCostCenterMasterJob,
      {
        churchId: args.churchId,
        amount: args.amount,
        costCenterId: args.costCenterId,
        operation: args.operation,
        availabilityAccount: args.availabilityAccount,
        financialRecordId: args.financialRecordId,
        period: args.period,
      },
      {
        jobId: buildFinancialEffectJobId(
          "cost-center-master",
          args.financialRecordId,
          `${args.costCenterId}-${args.availabilityAccount.symbol}`
        ),
      }
    )
  }
}
