import type { IJob } from "@/package/queue/domain"
import type { IAvailabilityAccountMasterRepository } from "../../domain/interfaces"
import type { IAvailabilityAccountRepository } from "@/FinanceConfig/domain"
import { AvailabilityAccount, TypeOperationMoney } from "../../domain"

import { UpdateAvailabilityAccountMaster } from "@/Financial/applications/UpdateAvailabilityAccountMaster"
import { Logger } from "@/Shared/adapter"

export type UpdateAvailabilityAccountBalanceRequest = {
  financialRecordId: string
  churchId: string
  availabilityAccount: any
  amount: number
  operationType: TypeOperationMoney
  period?: { year: number; month: number }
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

    const account = await this.availabilityAccountRepository.applyMovement({
      availabilityAccountId: args.availabilityAccount.availabilityAccountId,
      churchId: args.churchId,
      financialRecordId: args.financialRecordId,
      amount: Number(args.amount),
      operationType: args.operationType,
    })

    if (!account) {
      throw new Error("Availability account not found for financial movement")
    }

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
