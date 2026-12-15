import { Logger } from "@/Shared/adapter"
import { type IQueueService, QueueName } from "@/package/queue/domain"
import {
  AccountType,
  AvailabilityAccount,
  TypeOperationMoney,
} from "../../domain"
import type { UpdateAvailabilityAccountBalanceRequest } from "@/Financial/applications"

enum BankingOperationType {
  DEPOSIT = "DEPOSIT",
  WITHDRAWAL = "WITHDRAWAL",
  INTEREST = "INTEREST",
}

export class DispatchUpdateAvailabilityAccountBalance {
  private logger = Logger(DispatchUpdateAvailabilityAccountBalance.name)

  constructor(private readonly queueService: IQueueService) {}

  async execute(params: {
    financialRecordId: string
    churchId: string
    availabilityAccount: AvailabilityAccount
    operationType: TypeOperationMoney
    concept: string
    amount: number
    createdAt?: Date
    period: { year: number; month: number }
  }): Promise<void> {
    this.logger.info(`DispatchUpdateAvailabilityAccountBalance`, params)

    const { createdAt, concept, operationType, availabilityAccount, amount } =
      params

    await this.queueService.dispatch<UpdateAvailabilityAccountBalanceRequest>(
      QueueName.UpdateAvailabilityAccountBalanceJob,
      {
        financialRecordId: params.financialRecordId,
        churchId: params.churchId,
        availabilityAccount: {
          ...availabilityAccount.toPrimitives(),
          id: availabilityAccount.getId(),
        },
        amount: amount,
        operationType: operationType,
        period: params.period,
      }
    )

    if (availabilityAccount.getType() === AccountType.BANK) {
      await this.queueService.dispatch(QueueName.MovementBankRecordJob, {
        financialRecordId: params.financialRecordId,
        amount: amount,
        bankingOperation:
          operationType === TypeOperationMoney.MONEY_OUT
            ? BankingOperationType.WITHDRAWAL
            : BankingOperationType.DEPOSIT,
        concept: concept,
        bankId: availabilityAccount.getSource().bankId,
        createdAt: createdAt === undefined ? new Date() : new Date(createdAt),
      })
    }

    this.logger.info(`finished process`)
  }
}
