import type { IAvailabilityAccountRepository } from "@/FinanceConfig/domain/interfaces"
import { AvailabilityAccount, TypeOperationMoney } from "@/Financial/domain"
import type { DatabaseTransactionContext } from "@/Shared/adapter"

export class UpdateAvailabilityAccountBalance {
  constructor(
    private readonly availabilityAccountRepository: IAvailabilityAccountRepository
  ) {}

  async execute(
    account: AvailabilityAccount,
    amount: number,
    operationType: TypeOperationMoney,
    occurredAt: Date,
    transaction: DatabaseTransactionContext
  ): Promise<void> {
    const delta =
      operationType === TypeOperationMoney.MONEY_IN
        ? Number(amount)
        : -Number(amount)

    await this.availabilityAccountRepository.adjustBalance(
      {
        availabilityAccountId: account.getAvailabilityAccountId(),
        churchId: account.getChurchId(),
        delta,
        lastMove: occurredAt,
      },
      transaction
    )
  }
}
