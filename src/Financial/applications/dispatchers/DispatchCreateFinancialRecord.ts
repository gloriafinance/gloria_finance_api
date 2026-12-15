import type { FinancialRecordCreateQueue } from "../../domain"
import { Logger } from "@/Shared/adapter/CustomLogger"
import { type IQueueService, QueueName } from "@/package/queue/domain"

export class DispatchCreateFinancialRecord {
  private logger = Logger("DispatchFinancialRecord")

  constructor(private readonly queueService: IQueueService) {}

  async execute(
    financialRecord: FinancialRecordCreateQueue,
    options?: { jobId?: string }
  ): Promise<void> {
    this.logger.info(`DispatchFinancialRecord`, financialRecord)

    await this.queueService.dispatch(
      QueueName.CreateFinancialRecordJob,
      financialRecord,
      options
    )
  }
}
