import { SocketIOService } from "@/bootstrap"
import { Member } from "@/Church/domain"
import {
  ChurchMongoRepository,
  MemberMongoRepository,
} from "@/Church/infrastructure"
import { FinancialYearMongoRepository } from "@/ConsolidatedFinancial/infrastructure"
import {
  AvailabilityAccountMongoRepository,
  FinancialConceptMongoRepository,
} from "@/FinanceConfig/infrastructure/presistence"
import { RegisterContributionsOnline } from "@/Financial/applications"
import {
  createCancelFinancialRecord,
  createCreateFinancialRecord,
} from "@/Financial/infrastructure/factories/FinancialRecordUseCaseFactory"
import {
  BankingRefundAmountMismatch,
  BankingTransferCancellationMismatch,
  FinancialConcept,
  FinancialMovementNotFound,
  FinancialRecordSource,
  FinancialRecordStatus,
  FinancialRecordType,
  OnlineContributionsStatus,
} from "@/Financial/domain"
import {
  FinanceRecordMongoRepository,
  OnlineContributionsMongoRepository,
} from "@/Financial/infrastructure"
import { QueueService } from "@/package/queue/infrastructure"
import { DatabaseTransaction, Logger, Urn } from "@/Shared/adapter"
import {
  AmountValue,
  InstallmentsStatus,
  PaymentAmountExceedsPending,
  RealTimeEvent,
} from "@/Shared/domain"
import { StorageProviderService } from "@/Shared/infrastructure"
import { AsaasReceiptStorage } from "./AsaasReceiptStorage"
import {
  AccountReceivable,
  AccountReceivableNotFound,
} from "@/AccountsReceivable/domain"
import { PayAccountReceivable } from "@/AccountsReceivable/applications"
import { AccountsReceivableMongoRepository } from "@/AccountsReceivable/infrastructure/persistence/AccountsReceivableMongoRepository"

type Operation = {
  id: string
  bankId: string
  churchId: string
  amount: number
  transactionFeeInCents: number
  platformFeeInCents: number
  date: string
  invoice: string | null
  externalReference: string
  providerPaymentId: string
  status: "RECEIVED"
  payer?: { name: string; cpfCnpj: string }
}

type RefundOperation = {
  churchId: string
  amount: number
  providerPaymentId: string
}

export class ProcessAsaasTransactionService {
  private logger = Logger(ProcessAsaasTransactionService.name)

  constructor(
    private readonly availabilityAccountRepository = AvailabilityAccountMongoRepository.getInstance(),
    private readonly financialConceptRepository = FinancialConceptMongoRepository.getInstance(),
    private readonly financeRecordRepository = FinanceRecordMongoRepository.getInstance(),
    private readonly churchRepository = ChurchMongoRepository.getInstance()
  ) {}

  async handle(input: Operation) {
    this.logger.info("Processing Asaas transaction", input)

    const financialRecordId = Urn.create({
      entity: "financialRecord",
      entityId: input.id,
    })

    const exists = await this.financeRecordRepository.one({ financialRecordId })
    if (exists) {
      this.logger.info(
        `Financial record with ID ${financialRecordId} already exists. Skipping processing.`,
        input
      )
      return
    }

    await this.paymentIncome(input, financialRecordId)
  }

  /**
   * The provider returned money it had already received, so the income must be
   * reversed. The provider payment id is the durable identity of that payment
   * and the income stores it as its banking reference.
   */
  async refund(input: RefundOperation) {
    this.logger.info("Processing Asaas refund", input)

    const record = await this.financeRecordRepository.one({
      bankingExternalReference: input.providerPaymentId,
      churchId: input.churchId,
    })

    if (!record) {
      this.logger.error(
        `No income record found for the refunded provider payment`,
        input
      )
      throw new FinancialMovementNotFound()
    }

    if (record.getType() !== FinancialRecordType.INCOME) {
      this.logger.error(`Refund targets a non-income record`, {
        financialRecordId: record.getFinancialRecordId(),
        type: record.getType(),
      })
      throw new BankingTransferCancellationMismatch()
    }

    if (
      Math.round(record.getAmount() * 100) !== Math.round(input.amount * 100)
    ) {
      this.logger.error(`Refund amount differs from the registered income`, {
        financialRecordId: record.getFinancialRecordId(),
        incomeAmount: record.getAmount(),
        refundAmount: input.amount,
      })
      throw new BankingRefundAmountMismatch()
    }

    const contribution =
      await OnlineContributionsMongoRepository.getInstance().one({
        financialRecordId: record.getFinancialRecordId(),
      })

    await createCancelFinancialRecord(
      QueueService.getInstance()
    ).executeBankingTransferCancellation({
      existing: record,
      externalReference: input.providerPaymentId,
      contributionId: contribution?.getContributionId(),
      churchId: record.getChurchId(),
      createdBy: "system",
    })
  }

  private async paymentIncome(input: Operation, financialRecordId: string) {
    const availabilityAccount = await this.availabilityAccountRepository.one({
      "source.bankId": input.bankId,
    })

    if (!availabilityAccount) {
      this.logger.error(
        `Availability account with bank ID ${input.bankId} not found.`,
        input
      )

      throw new Error(
        `Availability account with bank ID ${input.bankId} not found.`
      )
    }

    const church = await this.churchRepository.one({ churchId: input.churchId })

    const voucher = await this.saveReceipt(input.id, input.invoice)
    const member = await this.lookMember(input.payer)

    if (input.externalReference.startsWith("urn:installment:")) {
      await this.paymentAccountReceivable({
        input,
        financialRecordId,
        availabilityAccountId: availabilityAccount.getAvailabilityAccountId(),
        voucher,
        member,
        symbol: church?.getSymbolFormatMoney()!,
      })
      return
    }

    const concept = await this.financialConceptRepository.one({
      financialConceptId: input.externalReference,
    })

    if (!concept) {
      this.logger.error(
        `Financial concept with ID ${input.externalReference} not found.`,
        input
      )

      throw new Error(
        `Financial concept with ID ${input.externalReference} not found.`
      )
    }

    let description = concept.getDescription()

    if (input.payer && concept.getTag() === "Tithes") {
      description += ":" + input.payer.name
    }

    await DatabaseTransaction.run(async (transaction) => {
      // The contribution link and the income commit together: a refund can
      // never observe an income without the contribution that owns it.
      await this.recordHistoryInContributions(
        {
          concept,
          input,
          voucher,
          member,
          financialRecordId,
        },
        transaction
      )

      await createCreateFinancialRecord().execute(
        {
          voucher,
          availabilityAccount,
          financialRecordId,
          createdBy: "system",
          description,
          financialConcept: concept,
          financialRecordType: FinancialRecordType.INCOME,
          source: FinancialRecordSource.AUTO,
          status: FinancialRecordStatus.RECONCILED,
          churchId: input.churchId,
          amount: input.amount,
          date: new Date(input.date),
          bankingExternalReference: input.providerPaymentId,
        },
        transaction
      )
    })

    await this.notify(member)
  }

  private async paymentAccountReceivable(params: {
    input: Operation
    financialRecordId: string
    availabilityAccountId: string
    voucher?: string
    member: Member | null
    symbol: string
  }) {
    const {
      input,
      financialRecordId,
      availabilityAccountId,
      voucher,
      member,
      symbol,
    } = params

    const account = await AccountsReceivableMongoRepository.getInstance().one({
      "installments.installmentId": input.externalReference,
      churchId: input.churchId,
    })

    if (!account) {
      throw new AccountReceivableNotFound()
    }

    if (input.amount > account.getAmountPending()) {
      throw new PaymentAmountExceedsPending()
    }

    const installmentIds = this.installmentIdsForPayment(
      input.externalReference,
      account,
      input.amount
    )

    await DatabaseTransaction.run(async (transaction) => {
      const processed = await new PayAccountReceivable(
        this.financialConceptRepository,
        this.availabilityAccountRepository,
        AccountsReceivableMongoRepository.getInstance(),
        this.financeRecordRepository,
        createCreateFinancialRecord()
      ).execute(
        {
          accountReceivableId: account.getAccountReceivableId(),
          installmentId: account.getInstallment(input.externalReference)
            ?.installmentId!,
          installmentIds,
          financialTransactionId: Urn.create({
            entity: "financialRecord",
            entityId: input.id,
          }),
          availabilityAccountId,
          churchId: input.churchId,
          amount: AmountValue.create(input.amount),
          date: new Date(input.date),
          voucher,
          concept: account.getFinancialConcept().getName(),
          createdBy: "system",
          symbol,
        },
        transaction
      )

      if (!processed) {
        return
      }

      await this.recordHistoryInContributions(
        {
          concept: account.getFinancialConcept(),
          input,
          voucher,
          member,
          accountReceivableId: account.getAccountReceivableId(),
        },
        transaction
      )
    })

    await this.notify(member)
  }

  private installmentIdsForPayment(
    installmentId: string,
    account: AccountReceivable,
    amount: number
  ): string[] {
    let remaining = amount
    const installmentIds: string[] = []

    for (const installment of account.getInstallments()) {
      if (remaining <= 0) break

      if (installment.status === InstallmentsStatus.PENDING) {
        installmentIds.push(installment.installmentId!)
        remaining -= Math.min(
          remaining,
          installment.amount ?? installment.amountPending
        )
      }
    }

    if (installmentIds.length === 0 || remaining > 0) {
      throw new PaymentAmountExceedsPending()
    }

    return installmentIds
  }

  private async notify(member: Member | null) {
    if (!member) {
      this.logger.info(
        "No member found for the payer. Skipping real-time notification.",
        member || {}
      )
      return
    }

    SocketIOService.getInstance().notifyClient(
      member.getMemberId(),
      RealTimeEvent.PaidPix,
      { payment: "finish" }
    )
  }

  private async lookMember(payer?: { name: string; cpfCnpj: string }) {
    if (!payer) {
      return null
    }

    const cpfCnpjFormat = (str: string) => {
      const nro = str.replace(/\D/g, "")

      if (nro.length === 11) {
        return `${nro.substring(0, 3)}.${nro.substring(3, 6)}.${nro.substring(6, 9)}-${nro.substring(9)}`
      } else if (nro.length === 14) {
        return `${nro.substring(0, 2)}.${nro.substring(2, 5)}.${nro.substring(5, 8)}/${nro.substring(8, 12)}-${nro.substring(12)}`
      }
    }

    const doc = cpfCnpjFormat(payer.cpfCnpj)

    return await MemberMongoRepository.getInstance().one({
      dni: doc,
    })
  }

  private async recordHistoryInContributions(
    params: {
      concept: FinancialConcept
      input: Operation
      voucher?: string
      member: Member | null
      accountReceivableId?: string
      financialRecordId?: string
    },
    transaction?: Parameters<RegisterContributionsOnline["execute"]>[3]
  ) {
    const {
      voucher,
      member,
      input,
      concept,
      accountReceivableId,
      financialRecordId,
    } = params

    if (!member) {
      this.logger.info(
        `No member found for payer ${input.payer?.name} with CPF/CNPJ ${input.payer?.cpfCnpj}. Skipping contribution registration.`,
        input
      )
      return
    }

    await new RegisterContributionsOnline(
      OnlineContributionsMongoRepository.getInstance(),
      StorageProviderService.getInstance(),
      FinancialYearMongoRepository.getInstance()
    ).execute(
      {
        status: OnlineContributionsStatus.PROCESSED,
        amount: input.amount,
        observation: "",
        paidAt: input.date,
        bankTransferReceipt: voucher,
        accountReceivableId,
        financialRecordId,
      },
      member,
      concept,
      transaction
    )
  }

  private async saveReceipt(
    id: string,
    transactionReceiptUrl: string | null
  ): Promise<string | undefined> {
    if (!transactionReceiptUrl) return undefined

    return new AsaasReceiptStorage().storeRemoteReceipt(
      id,
      transactionReceiptUrl
    )
  }
}
