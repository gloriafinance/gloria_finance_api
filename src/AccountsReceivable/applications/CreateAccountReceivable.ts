import {
  AccountReceivable,
  type AccountReceivableRequest,
  AccountReceivableType,
  type IAccountsReceivableRepository,
} from "@/AccountsReceivable/domain"
import { DatabaseTransaction, Logger } from "@/Shared/adapter"
import { GenericException } from "@/Shared/domain"
import type { IFinancialConceptRepository } from "@/Financial/domain/interfaces"
import type { IAvailabilityAccountRepository } from "@/FinanceConfig/domain/interfaces"
import type { CreateFinancialRecord } from "@/Financial/applications/financeRecord/CreateFinancialRecord"
import {
  FinancialRecordSource,
  FinancialRecordStatus,
} from "@/Financial/domain"
import { toFinancialRecordType } from "@/Financial/domain/mappers"
import { DateBR } from "@/Shared/helpers"

export class CreateAccountReceivable {
  private logger = Logger(CreateAccountReceivable.name)

  constructor(
    private readonly accountReceivableRepository: IAccountsReceivableRepository,
    private readonly financialConceptRepository: IFinancialConceptRepository,
    private readonly availabilityAccountRepository: IAvailabilityAccountRepository,
    private readonly createFinancialRecord: CreateFinancialRecord
  ) {}

  async execute(
    request: AccountReceivableRequest,
    actorUserId: string
  ): Promise<AccountReceivable> {
    const { churchId, financialConceptId, availabilityAccountId } = request

    const account = await DatabaseTransaction.run(async (transaction) => {
      const financialConcept = await this.financialConceptRepository.one(
        { churchId, financialConceptId },
        { transaction }
      )
      if (!financialConcept) {
        throw new GenericException("Financial concept not found")
      }

      const loanAccount =
        request.type === AccountReceivableType.LOAN
          ? await this.availabilityAccountRepository.one(
              { churchId, availabilityAccountId },
              { transaction }
            )
          : null

      if (request.type === AccountReceivableType.LOAN && !loanAccount) {
        throw new GenericException("Availability account not found")
      }

      const receivable = AccountReceivable.create({
        churchId,
        debtor: request.debtor,
        description: request.description,
        installments: request.installments,
        type: request.type,
        symbol: request.symbol,
        financialConcept,
        createdBy: request.createdBy,
      })
      receivable.accountAccepted(true)
      await this.accountReceivableRepository.upsert(receivable, transaction)

      if (loanAccount) {
        // The new receivable's total is already calculated by the domain.
        // The loan and its ledger effects share one transaction.
        await this.createFinancialRecord.execute(
          {
            createdBy: actorUserId,
            description: `${financialConcept.getName()}: ${request.debtor.name}`,
            financialConcept,
            churchId,
            amount: receivable.getAmountTotal(),
            date: DateBR(),
            financialRecordType: toFinancialRecordType(
              financialConcept.getType()
            ),
            availabilityAccount: loanAccount,
            status: FinancialRecordStatus.CLEARED,
            source: FinancialRecordSource.MANUAL,
          },
          transaction
        )
      }
      return receivable
    })

    this.logger.info("Account receivable created")
    return account
  }
}
