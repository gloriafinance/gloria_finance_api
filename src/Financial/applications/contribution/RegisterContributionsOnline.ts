import {
  AvailabilityAccount,
  FinancialConcept,
  OnlineContributions,
  OnlineContributionsStatus,
} from "../../domain"
import { AmountValue, type IStorageService } from "@/Shared/domain"
import { Member } from "@/Church/domain"
import type { IFinancialYearRepository } from "@/ConsolidatedFinancial/domain"
import { FinancialMonthValidator } from "@/ConsolidatedFinancial/applications"
import type { IOnlineContributionsRepository } from "../../domain/interfaces"
import { type DatabaseTransactionContext, Logger } from "@/Shared/adapter"
import { DateBR, StringToDate } from "@/Shared/helpers"

export class RegisterContributionsOnline {
  private logger = Logger("RegisterContributionsOnline")

  constructor(
    private readonly contributionRepository: IOnlineContributionsRepository,
    private readonly storageService: IStorageService,
    private readonly financialYearRepository: IFinancialYearRepository
  ) {}

  async execute(
    params: {
      status?: OnlineContributionsStatus
      amount: number
      observation?: string
      paidAt: string
      bankTransferReceipt: any
      installmentId?: string
      accountReceivableId?: string
      availabilityAccount?: AvailabilityAccount
      financialRecordId?: string
    },

    member: Member,
    financialConcept: FinancialConcept,
    transaction?: DatabaseTransactionContext
  ) {
    this.logger.info(
      `RegisterContributionsOnline contributionRequest: ${JSON.stringify(params)} member: ${member.getName()} financialConcept: ${financialConcept.getName()}`
    )

    const {
      bankTransferReceipt,
      paidAt,
      accountReceivableId,
      installmentId,
      observation,
      amount,
      availabilityAccount,
      financialRecordId,
      status,
    } = params
    const date = DateBR()

    // The received-payment webhook may be retried after the income was already
    // booked. The contribution is unique per financial record, so a repeated
    // registration must not create a second row or fail on the unique index.
    if (financialRecordId) {
      const existing = await this.contributionRepository.one(
        {
          financialRecordId,
        },
        { transaction }
      )

      if (existing) {
        this.logger.info(
          `Contribution for financial record ${financialRecordId} already exists. Skipping registration.`
        )
        return
      }
    }

    await new FinancialMonthValidator(this.financialYearRepository).validate(
      {
        churchId: member.getChurch().churchId,
        month: new Date(paidAt).getUTCMonth() + 1,
        year: date.getFullYear(),
      },
      transaction
    )

    let voucher = bankTransferReceipt
    if (voucher && typeof voucher !== "string") {
      voucher = await this.storageService.uploadFile(voucher)
    }

    const voucherPath = (voucher as string) || ""

    const contribution: OnlineContributions = OnlineContributions.create({
      status,
      amount: AmountValue.create(amount),
      member,
      financialConcept,
      bankTransferReceipt: voucherPath,
      observation,
      availabilityAccount,
      paidAt: StringToDate(paidAt),
      reference: {
        accountReceivableId: accountReceivableId,
        installmentId: installmentId,
      },
      financialRecordId,
    })

    await this.contributionRepository.upsert(contribution, transaction)
  }
}
