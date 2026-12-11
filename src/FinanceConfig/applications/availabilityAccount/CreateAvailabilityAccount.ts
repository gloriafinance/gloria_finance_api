import {
  AccountType,
  AvailabilityAccount,
  type AvailabilityAccountRequest,
  type IAvailabilityAccountRepository,
} from "@/FinanceConfig/domain"
import { Logger } from "@/Shared/adapter"
import { GenericException } from "@/Shared/domain"
import { AvailabilityAccountAlreadyExists } from "@/FinanceConfig/domain/exceptions/AvailabilityAccountAlreadyExists.exception.ts"

type CreateAvailabilityAccountRequest = Pick<
  AvailabilityAccountRequest,
  | "churchId"
  | "accountName"
  | "active"
  | "accountType"
  | "symbol"
  | "source"
  | "balance"
>

export class CreateAvailabilityAccount {
  private logger = Logger(CreateAvailabilityAccount.name)

  constructor(
    private readonly availabilityAccountRepository: IAvailabilityAccountRepository
  ) {}

  async execute(
    requestAvailabilityAccount: CreateAvailabilityAccountRequest
  ): Promise<void> {
    this.logger.info(
      `Creating availability account`,
      requestAvailabilityAccount
    )

    await this.validateSource(
      requestAvailabilityAccount.source,
      requestAvailabilityAccount.accountType
    )

    const availabilityAccount = AvailabilityAccount.create(
      requestAvailabilityAccount.churchId,
      requestAvailabilityAccount.accountName,
      requestAvailabilityAccount.active,
      requestAvailabilityAccount.accountType,
      requestAvailabilityAccount.symbol,
      requestAvailabilityAccount.source,
      requestAvailabilityAccount.balance
    )

    await this.availabilityAccountRepository.upsert(availabilityAccount)
    this.logger.info(`Finished creating availability account`)
  }

  private async validateSource(
    source: any,
    accountType: AccountType
  ): Promise<void> {
    if (accountType !== AccountType.BANK) {
      return
    }

    if (!source) {
      throw new GenericException(
        "The source field is mandatory for BANK account type."
      )
    }

    const account = await this.availabilityAccountRepository.one({
      "source.bankId": source.bankId,
    })

    if (account) {
      throw new AvailabilityAccountAlreadyExists(source.name)
    }
  }
}
