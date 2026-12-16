import type { FinancialRecordCreateQueue } from "@/Financial/domain"
import type { IJob } from "@/package/queue/domain"
import { Logger } from "@/Shared/adapter"
import type { CreateFinancialRecord } from "@/Financial/applications/financeRecord/CreateFinancialRecord"

export class CreateFinancialRecordJob implements IJob {
  private logger = Logger(CreateFinancialRecordJob.name)

  constructor(private readonly createFinancialRecord: CreateFinancialRecord) {}

  async handle(args: FinancialRecordCreateQueue): Promise<void> {
    this.logger.info(`CreateFinancialRecord`, {
      ...args,
      jobName: CreateFinancialRecordJob.name,
    })

    try {
      await this.createFinancialRecord.execute(args)
    } catch (e: any) {
      this.logger.error(`Error in create financial record process ${e.message}`)
      throw e
    }
  }
}
