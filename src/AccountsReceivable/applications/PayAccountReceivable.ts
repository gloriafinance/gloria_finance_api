import {
  DatabaseTransaction,
  type DatabaseTransactionContext,
  Logger,
} from "@/Shared/adapter"
import {
  AccountReceivable,
  AccountReceivableType,
  type IAccountsReceivableRepository,
  InstallmentNotFound,
  PayAccountReceivableNotFound,
  type PayAccountReceivableRequest,
} from "@/AccountsReceivable/domain"
import { ACCOUNTS_RECEIVABLE_REFERENCE_TYPE } from "@/Financial/domain"
import {
  FinancialConceptNotFound,
  type IFinancialConceptRepository,
  type IAvailabilityAccountRepository,
} from "@/FinanceConfig/domain"
import {
  FinancialRecordSource,
  FinancialRecordStatus,
  FinancialRecordType,
} from "@/Financial/domain"
import type { IFinancialRecordRepository } from "@/Financial/domain/interfaces"
import { PayInstallment } from "@/Shared/applications"
import { GenericException, PaymentAmountExceedsPending } from "@/Shared/domain"
import { SearchAvailabilityAccount } from "@/FinanceConfig/applications"
import { StorageProviderService } from "@/Shared/infrastructure"
import type { CreateFinancialRecord } from "@/Financial/applications/financeRecord/CreateFinancialRecord"

export class PayAccountReceivable {
  private logger = Logger(PayAccountReceivable.name)

  constructor(
    private readonly financialConceptRepository: IFinancialConceptRepository,
    private readonly availabilityAccountRepository: IAvailabilityAccountRepository,
    private readonly accountReceivableRepository: IAccountsReceivableRepository,
    private readonly financialRecordRepository: IFinancialRecordRepository,
    private readonly createFinancialRecord: CreateFinancialRecord
  ) {}

  async execute(
    req: PayAccountReceivableRequest,
    transaction?: DatabaseTransactionContext
  ): Promise<boolean> {
    this.logger.info(`Start Pay Account Receivable`, req)

    let uploadedVoucher: string | undefined
    if (req.file) {
      uploadedVoucher = await StorageProviderService.getInstance().uploadFile(
        req.file
      )
    }

    const voucher = uploadedVoucher ?? req.voucher

    try {
      const run = async (tx: DatabaseTransactionContext) =>
        this.executeInTransaction(req, voucher, tx)

      const processed = transaction
        ? await run(transaction)
        : await DatabaseTransaction.run(run)

      this.logger.info(`Finished Pay Account Receivable`)

      return processed
    } catch (e: any) {
      if (uploadedVoucher) {
        await StorageProviderService.getInstance()
          .deleteFile(uploadedVoucher)
          .catch(() => undefined)
      }
      this.logger.error(`Error pay account receivable`, e)
      throw e
    }
  }

  private async executeInTransaction(
    req: PayAccountReceivableRequest,
    voucher: string | undefined,
    transaction: DatabaseTransactionContext
  ): Promise<boolean> {
    const existingFinancialRecord = await this.financialRecordRepository.one(
      {
        financialRecordId: req.financialTransactionId,
      },
      { transaction }
    )

    if (existingFinancialRecord) {
      const reference = existingFinancialRecord.getReference()
      const expectedReferenceEntityId = `${req.accountReceivableId} installments ${req.installmentIds.join(",")}`
      const matches =
        existingFinancialRecord.getChurchId() === req.churchId &&
        existingFinancialRecord.getAmount() === req.amount.getValue() &&
        reference?.type === ACCOUNTS_RECEIVABLE_REFERENCE_TYPE &&
        reference.entityId === expectedReferenceEntityId

      if (!matches) {
        throw new GenericException(
          `Financial record ${req.financialTransactionId} does not match the requested receivable settlement`
        )
      }

      this.logger.info(
        `Financial record ${req.financialTransactionId} already exists; skipping receivable settlement`
      )
      return false
    }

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
      `Account Receivable ${req.accountReceivableId} updated, amount pending ${accountReceivable.getAmountPending()} status ${accountReceivable.getStatus()}`
    )

    await this.accountReceivableRepository.upsert(
      accountReceivable,
      transaction
    )

    this.logger.info(`Account Receivable ${req.accountReceivableId} updated`)

    const concept = await this.financialConcept(accountReceivable, transaction)

    await this.createFinancialRecord.execute(
      {
        financialRecordId: req.financialTransactionId,
        voucher,
        churchId: accountReceivable.getChurchId(),
        date: req.date,
        createdBy: req.createdBy,
        financialRecordType: FinancialRecordType.INCOME,
        source: FinancialRecordSource.AUTO,
        status: FinancialRecordStatus.CLEARED,
        amount: req.amount.getValue(),
        availabilityAccount,
        financialConcept: concept,
        description: `${concept.getDescription()}: ${accountReceivable.getDescription()}`,
        reference: {
          entityId: `${accountReceivable.getAccountReceivableId()} installments ${req.installmentIds.join(",")}`,
          type: ACCOUNTS_RECEIVABLE_REFERENCE_TYPE,
        },
      },
      transaction
    )

    return true
  }

  private async financialConcept(
    accountReceivable: AccountReceivable,
    transaction: DatabaseTransactionContext
  ) {
    if (accountReceivable.getType() === AccountReceivableType.LOAN) {
      const concept = await this.financialConceptRepository.one(
        {
          tag: "COLLECT_LOANS",
          churchId: accountReceivable.getChurchId(),
        },
        { transaction }
      )

      if (!concept) {
        throw new FinancialConceptNotFound()
      }

      return concept
    }

    return accountReceivable.getFinancialConcept()
  }
}
