import { DatabaseTransaction, Logger } from "@/Shared/adapter"
import {
  AccountReceivable,
  AccountReceivableType,
  type IAccountsReceivableRepository,
  InstallmentNotFound,
  PayAccountReceivableNotFound,
  type PayAccountReceivableRequest,
} from "@/AccountsReceivable/domain"
import { DispatchCreateFinancialRecord } from "@/Financial/applications"
import { ACCOUNTS_RECEIVABLE_REFERENCE_TYPE } from "@/Financial/domain"
import {
  FinancialRecordSource,
  FinancialRecordStatus,
  FinancialRecordType,
} from "@/Financial/domain"
import { PayInstallment } from "@/Shared/applications"
import { PaymentAmountExceedsPending } from "@/Shared/domain"
import type { IQueueService } from "@/package/queue/domain"
import { SearchAvailabilityAccount } from "@/FinanceConfig/applications"
import { StorageProviderService } from "@/Shared/infrastructure"
import type {
  IAvailabilityAccountRepository,
  IFinancialConceptRepository,
} from "@/FinanceConfig/domain"

export class PayAccountReceivable {
  private logger = Logger(PayAccountReceivable.name)

  constructor(
    private readonly financialConceptRepository: IFinancialConceptRepository,
    private readonly availabilityAccountRepository: IAvailabilityAccountRepository,
    private readonly accountReceivableRepository: IAccountsReceivableRepository,
    private readonly queueService: IQueueService
  ) {}

  async execute(req: PayAccountReceivableRequest) {
    this.logger.info(`Start Pay Account Receivable`, req)

    try {
      const eventData = await DatabaseTransaction.run(async (transaction) => {
        const accountReceivable: AccountReceivable | null =
          await this.accountReceivableRepository.one(
            {
              accountReceivableId: req.accountReceivableId,
            },
            { transaction }
          )

        if (!accountReceivable) {
          this.logger.debug(`Account Receivable not found`)
          throw new PayAccountReceivableNotFound()
        }

        const availabilityAccount = await new SearchAvailabilityAccount(
          this.availabilityAccountRepository
        ).execute(
          {
            availabilityAccountId: req.availabilityAccountId,
            churchId: accountReceivable.getChurchId(),
          },
          transaction
        )
        let amountPay = req.amount.getValue()

        for (const installmentId of req.installmentIds) {
          const installment = accountReceivable.getInstallment(installmentId)
          if (!installment) {
            this.logger.debug(`Installment ${installmentId} not found`)
            throw new InstallmentNotFound(installmentId)
          }

          amountPay = PayInstallment(installment, amountPay, this.logger)
        }

        if (amountPay > 0) {
          throw new PaymentAmountExceedsPending()
        }

        accountReceivable.updateAmount(req.amount)

        this.logger.info(
          `Account Receivable ${req.accountReceivableId} updated, amount pending ${accountReceivable.getAmountPending()} 
      status ${accountReceivable.getStatus()}`
        )

        await this.accountReceivableRepository.upsert(
          accountReceivable,
          transaction
        )

        this.logger.info(
          `Account Receivable ${req.accountReceivableId} updated`
        )

        const concept = await this.financialConcept(accountReceivable)

        return { availabilityAccount, accountReceivable, concept }
      })

      let voucher = undefined
      if (req.file) {
        voucher = await StorageProviderService.getInstance().uploadFile(
          req.file
        )
      }

      await new DispatchCreateFinancialRecord(this.queueService).execute({
        financialRecordId: req.financialTransactionId,
        voucher: voucher ?? req.voucher,
        churchId: eventData.accountReceivable.getChurchId(),
        date: req.date,
        createdBy: req.createdBy,
        financialRecordType: FinancialRecordType.INCOME,
        source: FinancialRecordSource.AUTO,
        status: FinancialRecordStatus.CLEARED,
        amount: req.amount.getValue(),
        availabilityAccount: {
          ...eventData.availabilityAccount.toPrimitives(),
          id: eventData.availabilityAccount.getId(),
        },
        financialConcept: eventData.concept,
        description: `${eventData.concept.getDescription()}: ${eventData.accountReceivable.getDescription()}`,
        reference: {
          entityId: `${eventData.accountReceivable.getAccountReceivableId()} installments ${req.installmentIds.join(",")}`,
          type: ACCOUNTS_RECEIVABLE_REFERENCE_TYPE,
        },
      })

      this.logger.info(`Finished Pay Account Receivable`)
    } catch (e: any) {
      this.logger.error(`Error pay account receivable`, e)
      throw e
    }
  }

  private async financialConcept(accountReceivable: AccountReceivable) {
    if (accountReceivable.getType() === AccountReceivableType.LOAN) {
      return (await this.financialConceptRepository.one({
        tag: "COLLECT_LOANS",
        churchId: accountReceivable.getChurchId(),
      }))!
    }

    return accountReceivable.getFinancialConcept()
  }
}
