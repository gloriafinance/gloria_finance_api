import type { IAvailabilityAccountMasterRepository } from "../domain/interfaces"
import { AvailabilityAccount, TypeOperationMoney } from "../domain"
import type { DatabaseTransactionContext } from "@/Shared/adapter"
import { Logger } from "@/Shared/adapter"
import { DateBR } from "@/Shared/helpers"

export class UpdateAvailabilityAccountMaster {
  private logger = Logger("UpdateAvailabilityAccountMaster")

  constructor(
    private readonly availabilityAccountMasterRepository: IAvailabilityAccountMasterRepository
  ) {}

  async execute(
    account: AvailabilityAccount,
    amount: number,
    operationType: TypeOperationMoney,
    period: { year: number; month: number },
    transaction: DatabaseTransactionContext
  ): Promise<void> {
    this.logger.info(`UpdateAvailabilityAccountMaster`, {
      availabilityAccountId: account.getAvailabilityAccountId(),
      churchId: account.getChurchId(),
      amount,
      operationType,
      period,
    })

    await this.availabilityAccountMasterRepository.incrementMovement(
      {
        availabilityAccountId: account.getAvailabilityAccountId(),
        churchId: account.getChurchId(),
        accountName: account.getAccountName(),
        symbol: account.getSymbol(),
        amount: Number(amount),
        operationType,
        period,
        updatedAt: DateBR(),
      },
      transaction
    )
  }
}
