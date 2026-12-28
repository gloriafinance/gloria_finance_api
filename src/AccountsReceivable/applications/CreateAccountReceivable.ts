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
  type AvailabilityAccount,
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
    if (
      typeof churchId !== "string" ||
      !churchId ||
      request.church.getChurchId() !== churchId ||
      typeof financialConceptId !== "string" ||
      !financialConceptId ||
      financialConceptId.trim() !== financialConceptId
    ) {
      throw new GenericException("Financial concept or church not found")
    }

    const account = await DatabaseTransaction.run(async (transaction) => {
      const financialConcept = await this.financialConceptRepository.one(
        { financialConceptId, churchId },
        { transaction }
      )
      if (
        !financialConcept ||
        financialConcept.getChurchId() !== churchId ||
        financialConcept.getFinancialConceptId() !== financialConceptId
      ) {
        throw new GenericException("Financial concept not found")
      }

      const isLoan = request.type === AccountReceivableType.LOAN
      let availabilityAccount: AvailabilityAccount | null = null
      if (isLoan) {
        if (
          typeof availabilityAccountId !== "string" ||
          !availabilityAccountId ||
          availabilityAccountId.trim() !== availabilityAccountId ||
          typeof actorUserId !== "string" ||
          !actorUserId
        ) {
          throw new GenericException("Availability account or actor not found")
        }
        availabilityAccount = await this.availabilityAccountRepository.one(
          { availabilityAccountId, churchId },
          { transaction }
        )
        if (
          !availabilityAccount ||
          availabilityAccount.getChurchId() !== churchId ||
          availabilityAccount.getAvailabilityAccountId() !==
            availabilityAccountId
        ) {
          throw new GenericException("Availability account not found")
        }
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

      if (isLoan) {
        if (!availabilityAccount)
          throw new GenericException("Availability account not found")
        // The new receivable's total is already calculated by the domain.
        // The loan and its ledger effects share one transaction.
        await this.createFinancialRecord.execute(
          {
            createdBy: actorUserId,
            description: `${financialConcept.getName()}: ${request.debtor.name}`,
            financialConcept,
            churchId,
            amount: receivable.toPrimitives().amountTotal,
            date: DateBR(),
            financialRecordType: toFinancialRecordType(
              financialConcept.getType()
            ),
            availabilityAccount,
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
