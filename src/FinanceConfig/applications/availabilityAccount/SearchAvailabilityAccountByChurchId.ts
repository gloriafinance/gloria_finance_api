import {
  AvailabilityAccount,
  AccountType,
  type IAvailabilityAccountRepository,
} from "@/FinanceConfig/domain"
import { Logger } from "@/Shared/adapter"
import { GenericException } from "@/Shared/domain"
import { requireFinancialCurrencySymbol } from "@/Financial/domain/FinancialCurrencySymbol"

const MAX_ACTIVE_ACCOUNTS = 1000

export class SearchAvailabilityAccountByChurchId {
  private logger = Logger(SearchAvailabilityAccountByChurchId.name)

  constructor(
    private readonly availabilityAccountRepository: IAvailabilityAccountRepository
  ) {}

  async execute(churchId: string): Promise<AvailabilityAccount[]> {
    if (
      typeof churchId !== "string" ||
      !churchId ||
      churchId.trim() !== churchId
    ) {
      throw new GenericException(
        "A church is required to list availability accounts"
      )
    }
    this.logger.info(`Search availability account for church ${churchId}`)
    const accounts = await this.availabilityAccountRepository.many(
      { churchId, active: true },
      { limit: MAX_ACTIVE_ACCOUNTS + 1 }
    )
    if (accounts.length > MAX_ACTIVE_ACCOUNTS) {
      throw new GenericException(
        "Availability account catalog exceeds the supported limit"
      )
    }
    for (const account of accounts) {
      if (
        account.getChurchId() !== churchId ||
        account.isActive() !== true ||
        typeof account.getAccountName() !== "string" ||
        !account.getAccountName().trim() ||
        !Object.values(AccountType).includes(account.getType()) ||
        !Number.isFinite(account.getBalance())
      ) {
        throw new GenericException("Invalid availability account data")
      }
      requireFinancialCurrencySymbol(account.getSymbol())
      account.getLastUpdate()
    }
    return accounts
  }
}
