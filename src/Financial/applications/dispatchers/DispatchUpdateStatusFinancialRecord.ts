import { type IQueueService, QueueName } from "@/package/queue/domain"
import { Logger } from "@/Shared/adapter"
import { FinancialRecordStatus } from "@/Financial/domain"

export type UpdateStatusFinancialRecordQueue = {
  financialRecord: any
  status: FinancialRecordStatus
}

export class DispatchUpdateStatusFinancialRecord {
  private logger = Logger(DispatchUpdateStatusFinancialRecord.name)

  constructor(private readonly queueService: IQueueService) {}

  async execute(
    financialRecord: UpdateStatusFinancialRecordQueue
  ): Promise<void> {
    this.logger.info(`DispatchUpdateStatusFinancialRecord`, financialRecord)

    await this.queueService.dispatchConfirmed(
      QueueName.UpdateFinancialRecordJob,
      financialRecord
    )
  }
}
