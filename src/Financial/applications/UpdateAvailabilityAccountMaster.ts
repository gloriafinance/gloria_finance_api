import type { IAvailabilityAccountMasterRepository } from "../domain/interfaces"
import { AvailabilityAccount } from "../domain"
import IdentifyAvailabilityAccountMaster from "./helpers/MasterBalanceIdentifier"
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
    period: { year: number; month: number } = {
      year: new Date().getFullYear(),
      month: new Date().getMonth() + 1,
    },
    financialRecordId?: string
  ) {
    if (!financialRecordId) {
      throw new Error(
        "Financial record identity is required for balance master updates"
      )
    }
    this.logger.info(`UpdateAvailabilityAccountMaster`, account)
    const identifyAvailabilityAccountMaster = IdentifyAvailabilityAccountMaster(
      account.getAvailabilityAccountId(),
      period
    )

    this.logger.info(
      `Search AvailabilityAccountMaster ${identifyAvailabilityAccountMaster}`
    )

    await this.availabilityAccountMasterRepository.applyMovement({
      account,
      amount: Number(amount),
      operationType,
      period,
      financialRecordId,
    })

    this.logger.info(`UpdateAvailabilityAccountMaster finish`, {
      availabilityAccountMasterId: identifyAvailabilityAccountMaster,
      financialRecordId,
    })
  }
}
