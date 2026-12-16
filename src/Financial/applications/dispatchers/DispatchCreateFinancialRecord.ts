import type { FinancialRecordCreateQueue } from "../../domain"
import { Logger } from "@/Shared/adapter/CustomLogger"
import {
  type IQueueService,
  type QueueDispatchOptions,
  QueueName,
} from "@/package/queue/domain"

export class DispatchCreateFinancialRecord {
  private logger = Logger("DispatchFinancialRecord")

  constructor(private readonly queueService: IQueueService) {}

  async execute(
    financialRecord: FinancialRecordCreateQueue,
    options?: QueueDispatchOptions
  ): Promise<void> {
    this.logger.info(`DispatchFinancialRecord`, financialRecord)

    this.queueService.dispatch(
      QueueName.CreateFinancialRecordJob,
      financialRecord,
      options
    )
  }

  async executeConfirmed(
    financialRecord: FinancialRecordCreateQueue,
    options?: QueueDispatchOptions
  ): Promise<void> {
    this.logger.info(`DispatchFinancialRecord`, financialRecord)

    await this.queueService.dispatchConfirmed(
      QueueName.CreateFinancialRecordJob,
      financialRecord,
      options
    )
  }
}
