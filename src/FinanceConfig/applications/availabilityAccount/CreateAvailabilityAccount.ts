import {
  AccountType,
  AvailabilityAccount,
  type AvailabilityAccountRequest,
  type IAvailabilityAccountRepository,
} from "@/FinanceConfig/domain"
import { Logger } from "@/Shared/adapter"
import type { IBankRepository } from "@/Banking/domain/interfaces/BankRepository.interface"
import { GenericException } from "@/Shared/domain"
import { AvailabilityAccountAlreadyExists } from "@/FinanceConfig/domain/exceptions/AvailabilityAccountAlreadyExists.exception.ts"

type CreateAvailabilityAccountRequest = Pick<
  AvailabilityAccountRequest,
  "churchId" | "accountName" | "active" | "accountType" | "symbol" | "balance"
> & { source?: unknown }

export class CreateAvailabilityAccount {
  private logger = Logger(CreateAvailabilityAccount.name)

  constructor(
    private readonly availabilityAccountRepository: IAvailabilityAccountRepository,
    private readonly bankRepository: IBankRepository
  ) {}

  async execute(
    requestAvailabilityAccount: CreateAvailabilityAccountRequest
  ): Promise<void> {
    this.logger.info("Creating availability account")

    const source = await this.resolveSource(requestAvailabilityAccount)

    const availabilityAccount = AvailabilityAccount.create(
      requestAvailabilityAccount.churchId,
      requestAvailabilityAccount.accountName,
      requestAvailabilityAccount.active,
      requestAvailabilityAccount.accountType,
      requestAvailabilityAccount.symbol,
      source,
      requestAvailabilityAccount.balance
    )

    await this.availabilityAccountRepository.upsert(availabilityAccount)
    this.logger.info(`Finished creating availability account`)
  }

  private async resolveSource({
    churchId,
    accountType,
    source,
  }: CreateAvailabilityAccountRequest): Promise<unknown> {
    if (accountType !== AccountType.BANK) return source

    if (typeof source !== "string" || !source || source.trim() !== source) {
      throw new GenericException("An exact bank ID is required")
    }

    const bank = await this.bankRepository.one({ churchId, bankId: source })
    if (
      !bank ||
      bank.getBankId() !== source ||
      bank.getChurchId() !== churchId
    ) {
      throw new GenericException("Bank not found")
    }

    const account = await this.availabilityAccountRepository.one({
      "source.bankId": source,
    })

    if (account) {
      throw new AvailabilityAccountAlreadyExists(bank.getBankName())
    }

    return bank
  }
}
