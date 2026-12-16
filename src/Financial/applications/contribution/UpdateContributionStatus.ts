import {
  ContributionNotFound,
  FinancialRecordSource,
  FinancialRecordStatus,
  FinancialRecordType,
  OnlineContributions,
  OnlineContributionsStatus,
} from "../../domain"
import type {
  IFinancialRecordRepository,
  IOnlineContributionsRepository,
} from "../../domain/interfaces"
import type {
  IFinancialConceptRepository,
  IAvailabilityAccountRepository,
} from "@/FinanceConfig/domain"
import { DatabaseTransaction, Logger } from "@/Shared/adapter"
import { AmountValue } from "@/Shared/domain"
import { PayAccountReceivable } from "@/AccountsReceivable/applications"
import type { IAccountsReceivableRepository } from "@/AccountsReceivable/domain"
import type { CreateFinancialRecord } from "@/Financial/applications/financeRecord/CreateFinancialRecord"

export class UpdateContributionStatus {
  private logger = Logger(UpdateContributionStatus.name)

  constructor(
    private readonly financialConceptRepository: IFinancialConceptRepository,
    private readonly contributionRepository: IOnlineContributionsRepository,
    private readonly createFinancialRecord: CreateFinancialRecord,
    private readonly availabilityAccountRepository: IAvailabilityAccountRepository,
    private readonly accountReceivableRepository: IAccountsReceivableRepository,
    private readonly financialRecordRepository: IFinancialRecordRepository
  ) {}

  async execute(params: {
    contributionId: string
    status: OnlineContributionsStatus
    createdBy: string
    symbol: string
    availabilityAccountId: string
  }): Promise<void> {
    const { contributionId, status, createdBy, symbol, availabilityAccountId } =
      params

    this.logger.info(
      `UpdateContributionStatus contributionId: ${contributionId}, status: ${status}`
    )

    await DatabaseTransaction.run(async (transaction) => {
      const contribution: OnlineContributions | null =
        await this.contributionRepository.one(
          { contributionId },
          { transaction }
        )

      if (!contribution) {
        this.logger.info(`Contribution with id ${contributionId} not found`)
        throw new ContributionNotFound()
      }

      if (
        contribution.getStatus() === OnlineContributionsStatus.PROCESSED &&
        status === OnlineContributionsStatus.PROCESSED
      ) {
        this.logger.info(
          `Contribution with id ${contributionId} was already processed`
        )
        return
      }

      if (status === OnlineContributionsStatus.PROCESSED) {
        const availabilityAccount =
          await this.availabilityAccountRepository.one(
            { availabilityAccountId },
            { transaction }
          )

        if (!availabilityAccount) {
          throw new Error(
            `Availability account ${availabilityAccountId} not found`
          )
        }

        contribution.setAvailabilityAccount(availabilityAccount)
      }

      contribution.updateStatus(status)
      await this.contributionRepository.upsert(contribution, transaction)

      this.logger.info(`Contribution with id ${contributionId} updated`)

      if (contribution.getStatus() !== OnlineContributionsStatus.PROCESSED) {
        return
      }

      if (
        contribution.getAccountReceivableId() &&
        contribution.getInstallmentId()
      ) {
        const concept = contribution.getFinancialConcept()
        const availabilityAccount = contribution.getAvailabilityAccount()

        if (!availabilityAccount) {
          throw new Error(
            `Contribution ${contributionId} does not have an availability account`
          )
        }

        await new PayAccountReceivable(
          this.financialConceptRepository,
          this.availabilityAccountRepository,
          this.accountReceivableRepository,
          this.financialRecordRepository,
          this.createFinancialRecord
        ).execute(
          {
            accountReceivableId: contribution.getAccountReceivableId()!,
            installmentId: contribution.getInstallmentId()!,
            installmentIds: [contribution.getInstallmentId()!],
            financialTransactionId: contribution.getBankTransferReceipt(),
            availabilityAccountId:
              availabilityAccount.getAvailabilityAccountId(),
            churchId: contribution.getMember().getChurchId(),
            amount: AmountValue.create(contribution.getAmount()),
            date: contribution.getPaidAt(),
            voucher: contribution.getBankTransferReceipt(),
            concept: concept.getName(),
            createdBy: createdBy,
            symbol,
          },
          transaction
        )

        return
      }

      const concept = contribution.getFinancialConcept()
      const availabilityAccount = contribution.getAvailabilityAccount()

      if (!availabilityAccount) {
        throw new Error(
          `Contribution ${contributionId} does not have an availability account`
        )
      }

      await this.createFinancialRecord.execute(
        {
          financialConcept: concept,
          amount: contribution.getAmount(),
          churchId: contribution.getChurchId(),
          date: contribution.getPaidAt(),
          createdBy,
          financialRecordType: FinancialRecordType.INCOME,
          source: FinancialRecordSource.AUTO,
          status: FinancialRecordStatus.CLEARED,
          availabilityAccount,
          voucher: contribution.getBankTransferReceipt(),
          description: `${concept.getName()}: ${contribution.getMember().getName()}`,
        },
        transaction
      )
    })
  }
}
