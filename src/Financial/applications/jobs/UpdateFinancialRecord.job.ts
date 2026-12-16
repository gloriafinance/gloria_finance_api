import type { IFinancialYearRepository } from "@/ConsolidatedFinancial/domain"
import type { IFinancialRecordRepository } from "@/Financial/domain/interfaces"
import type { IAvailabilityAccountRepository } from "@/FinanceConfig/domain"
import { Logger } from "@/Shared/adapter"

import { UpdateFinancialRecord } from "@/Financial/applications/financeRecord/UpdateFinancialRecord"
import type { IJob } from "@/package/queue/domain"
import type { UpdateStatusFinancialRecordQueue } from "@/Financial/applications"
import type { ApplyFinancialRecordEffects } from "@/Financial/applications/financeRecord/ApplyFinancialRecordEffects"

export class UpdateFinancialRecordJob implements IJob {
  private logger = Logger(UpdateFinancialRecordJob.name)

  constructor(
    private readonly financialYearRepository: IFinancialYearRepository,
    private readonly financialRecordRepository: IFinancialRecordRepository,
    private readonly availabilityAccountRepository: IAvailabilityAccountRepository,
    private readonly applyFinancialRecordEffects: ApplyFinancialRecordEffects
  ) {}

  async handle(args: UpdateStatusFinancialRecordQueue): Promise<void> {
    this.logger.info(`UpdateFinancialRecord handle`, {
      ...args,
      jobName: UpdateFinancialRecordJob.name,
      churchId: args.financialRecord?.churchId,
      financialRecordId: args.financialRecord?.financialRecordId,
    })

    await new UpdateFinancialRecord(
      this.financialYearRepository,
      this.financialRecordRepository,
      this.availabilityAccountRepository,
      this.applyFinancialRecordEffects
    ).execute(args)
  }
}
