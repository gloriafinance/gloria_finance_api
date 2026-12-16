import type { IJob } from "@/package/queue/domain"
import type { IAvailabilityAccountRepository } from "@/FinanceConfig/domain"
import type { IAvailabilityAccountMasterRepository } from "../../domain/interfaces"
import { TypeOperationMoney } from "../../domain"

import { UpdateAvailabilityAccountMaster } from "@/Financial/applications/UpdateAvailabilityAccountMaster"
import { Logger } from "@/Shared/adapter"

export type UpdateAvailabilityAccountBalanceRequest = {
  availabilityAccount: any
  amount: number
  operationType: TypeOperationMoney
  period?: { year: number; month: number }
  financialRecordId?: string
  churchId?: string
}

export class UpdateAvailabilityAccountBalanceJob implements IJob {
  private logger = Logger("UpdateAvailabilityAccountBalance")

  constructor(
    private readonly availabilityAccountRepository: IAvailabilityAccountRepository,
    private readonly availabilityAccountMasterRepository: IAvailabilityAccountMasterRepository
  ) {}

  async handle(args: UpdateAvailabilityAccountBalanceRequest): Promise<void> {
    this.logger.info(`UpdateAvailabilityAccountBalance`, {
      ...args,
      jobName: UpdateAvailabilityAccountBalanceJob.name,
    })

    const account = (await this.availabilityAccountRepository.applyMovement({
      availabilityAccountId: args.availabilityAccount.availabilityAccountId,
      churchId: args.churchId ?? args.availabilityAccount.churchId,
      financialRecordId: args.financialRecordId,
      amount: Number(args.amount),
      operationType: args.operationType,
    }))!

    this.logger.info(`UpdateAvailabilityAccountBalance finish`, {
      jobName: UpdateAvailabilityAccountBalanceJob.name,
      availabilityAccountId: account.getAvailabilityAccountId(),
      churchId: account.getChurchId(),
      amount: args.amount,
      operationType: args.operationType,
    })

    await new UpdateAvailabilityAccountMaster(
      this.availabilityAccountMasterRepository
    ).execute(
      account,
      Number(args.amount),
      args.operationType,
      args.period,
      args.financialRecordId
    )
  }
}
