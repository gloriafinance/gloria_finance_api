import {
  type IAvailabilityAccountRepository,
  type UpdateAvailabilityAccountRequest,
} from "@/FinanceConfig/domain"
import { Logger } from "@/Shared/adapter"

export class UpdateAvailabilityAccount {
  private logger = Logger(UpdateAvailabilityAccount.name)

  constructor(
    private readonly availabilityAccountRepository: IAvailabilityAccountRepository
  ) {}

  async execute(request: UpdateAvailabilityAccountRequest): Promise<void> {
    this.logger.info(`Updating availability account`, request)

    await this.availabilityAccountRepository.updateAdminInfo({
      availabilityAccountId: request.availabilityAccountId,
      churchId: request.churchId,
      accountName: request.accountName,
      active: request.active,
    })

    this.logger.info(`Finished updating availability account`)
  }
}
