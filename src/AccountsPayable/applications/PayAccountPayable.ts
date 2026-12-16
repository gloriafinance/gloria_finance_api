import { DatabaseTransaction, Logger } from "@/Shared/adapter"
import {
  AccountPayable,
  AccountPayableNotFound,
  type IAccountPayableRepository,
  InstallmentNotFound,
  type PayAccountPayableRequest,
} from "@/AccountsPayable/domain"
import { AmountValue, PaymentAmountExceedsPending } from "@/Shared/domain"
import { PayInstallment } from "@/Shared/applications"
import {
  FinancialConceptNotFound,
  type CostCenter,
  type IAvailabilityAccountRepository,
  type IFinancialConceptRepository,
  type IFinancialConfigurationRepository,
} from "@/FinanceConfig/domain"
import { type IQueueService, QueueName } from "@/package/queue/domain"
import { StorageProviderService } from "@/Shared/infrastructure"
import { DateBR } from "@/Shared/helpers"
import {
  FinancialRecordSource,
  FinancialRecordStatus,
  FinancialRecordType,
} from "@/Financial/domain"
import { SearchAvailabilityAccount } from "@/FinanceConfig/applications"
import type { CreateFinancialRecord } from "@/Financial/applications/financeRecord/CreateFinancialRecord"

export class PayAccountPayable {
  private logger = Logger(PayAccountPayable.name)

  constructor(
    private readonly availabilityAccountRepository: IAvailabilityAccountRepository,
    private readonly accountPayableRepository: IAccountPayableRepository,
    private readonly queueService: IQueueService,
    private readonly financialConceptRepository: IFinancialConceptRepository,
    private readonly financialConfigurationRepository: IFinancialConfigurationRepository,
    private readonly createFinancialRecord: CreateFinancialRecord
  ) {}

  async execute(req: PayAccountPayableRequest & { amount: AmountValue }) {
    this.logger.info(`Start Pay Account Payable`, req)

    let voucher: string | undefined
    if (req.file) {
      voucher = await StorageProviderService.getInstance().uploadFile(req.file)
    }

    try {
      const accountPayable = await DatabaseTransaction.run(
        async (transaction) => {
          const payable = await this.accountPayableRepository.one(
            {
              accountPayableId: req.accountPayableId,
            },
            { transaction }
          )

          if (!payable) {
            this.logger.debug(`Account Payable not found`)
            throw new AccountPayableNotFound()
          }

          const concept = await this.financialConceptRepository.one(
            {
              tag: "Accounts to Pay",
              churchId: payable.getChurchId(),
            },
            { transaction }
          )

          if (!concept) {
            this.logger.debug(`Financial Concept 'Contas a Pagar' not found`)
            throw new FinancialConceptNotFound()
          }

          const availabilityAccount = await new SearchAvailabilityAccount(
            this.availabilityAccountRepository
          ).execute(
            {
              availabilityAccountId: req.availabilityAccountId,
              churchId: payable.getChurchId(),
            },
            transaction
          )
          let amountPay = req.amount.getValue()

          for (const installmentId of req.installmentIds) {
            const installment = payable.getInstallment(installmentId)
            if (!installment) {
              this.logger.debug(`Installment ${installmentId} not found`)
              throw new InstallmentNotFound(installmentId)
            }
            amountPay = PayInstallment(installment, amountPay, this.logger)
          }

          if (amountPay > 0) {
            throw new PaymentAmountExceedsPending()
          }

          payable.updateAmount(req.amount)
          await this.accountPayableRepository.upsert(payable, transaction)

          this.logger.info(
            `Account Payable ${req.accountPayableId} updated, amount pending ${payable.getAmountPending()} status ${payable.getStatus()}`
          )

          let costCenter: CostCenter | undefined
          if (req.costCenterId) {
            costCenter =
              await this.financialConfigurationRepository.findCostCenterByCostCenterId(
                req.costCenterId,
                payable.getChurchId(),
                transaction
              )
          }

          await this.createFinancialRecord.execute(
            {
              churchId: payable.getChurchId(),
              costCenter,
              voucher,
              date: DateBR(),
              createdBy: req.createdBy,
              availabilityAccount,
              financialRecordType: FinancialRecordType.OUTGO,
              source: FinancialRecordSource.AUTO,
              status: FinancialRecordStatus.CLEARED,
              amount: req.amount.getValue(),
              financialConcept: concept,
              description: `pagamento de conta a pagar (${payable.getDescription()}): parcela: ${req.installmentIds.join(",")}`,
              reference: {
                entityId: `${payable.getAccountPayableId()} installments ${req.installmentIds.join(",")}`,
                type: "AccountPayable",
              },
            },
            transaction
          )

          return payable
        }
      )

      this.dispatchPurchaseUpdate(accountPayable)

      this.logger.info(`Finished Pay Account Payable`)
    } catch (error: any) {
      if (voucher) {
        await StorageProviderService.getInstance()
          .deleteFile(voucher)
          .catch(() => undefined)
      }

      this.logger.error(`Error paying Account Payable`, error)
      throw error
    }
  }

  private dispatchPurchaseUpdate(accountPayable: AccountPayable) {
    this.queueService.dispatch(QueueName.PurchasesEvent, {
      event: "update",
      source: "accountPayablePaid",
      data: {
        accountPayableId: accountPayable.getAccountPayableId(),
        amountPaid: accountPayable.getAmountPaid(),
        amountTotal: accountPayable.getAmountTotal(),
        installments: {
          installments: accountPayable.getNumberInstallments(),
          installmentsPaid: accountPayable.getAmountFeesPaid(),
        },
      },
    })
  }
}
