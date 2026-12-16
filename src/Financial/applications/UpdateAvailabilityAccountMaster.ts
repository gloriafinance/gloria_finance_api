import type { IAvailabilityAccountMasterRepository } from "../domain/interfaces"
import { AvailabilityAccount } from "../domain"
import { Logger } from "@/Shared/adapter"

export class UpdateAvailabilityAccountMaster {
  private logger = Logger("UpdateAvailabilityAccountMaster")

  constructor(
    private readonly availabilityAccountMasterRepository: IAvailabilityAccountMasterRepository
  ) {}

  async execute(
    account: AvailabilityAccount,
    amount: number,
    operationType: "MONEY_IN" | "MONEY_OUT",
    period?: { year: number; month: number },
    financialRecordId?: string
  ) {
    this.logger.info(`UpdateAvailabilityAccountMaster`, account)

    const now = new Date()
    await this.availabilityAccountMasterRepository.applyMovement({
      account,
      amount: Number(amount),
      operationType,
      period: period ?? { year: now.getFullYear(), month: now.getMonth() + 1 },
      financialRecordId,
    })

    this.logger.info(`UpdateAvailabilityAccountMaster finish`, account)
  }
}
