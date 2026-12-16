import {
  BankStatementStatus,
  type IBankStatementRepository,
  type LinkBankStatementRequest,
} from "@/Banking/domain"
import { FinancialRecordStatus } from "@/Financial/domain"
import type { IFinancialRecordRepository } from "@/Financial/domain/interfaces"
import { DatabaseTransaction } from "@/Shared/adapter"
import type { UpdateFinancialRecord } from "@/Financial/applications/financeRecord/UpdateFinancialRecord"

export class LinkBankStatementToFinancialRecord {
  constructor(
    private readonly bankStatementRepository: IBankStatementRepository,
    private readonly financialRecordRepository: IFinancialRecordRepository,
    private readonly updateFinancialRecord: UpdateFinancialRecord
  ) {}

  async execute(request: LinkBankStatementRequest): Promise<void> {
    await DatabaseTransaction.run(async (transaction) => {
      const statement = await this.bankStatementRepository.one(
        {
          churchId: request.churchId,
          bankStatementId: request.bankStatementId,
        },
        { transaction }
      )

      if (!statement) {
        throw new Error("Bank statement not found")
      }

      const financialRecord = await this.financialRecordRepository.one(
        {
          churchId: request.churchId,
          financialRecordId: request.financialRecordId,
        },
        { transaction }
      )

      if (!financialRecord) {
        throw new Error("Financial record not found")
      }

      if (
        statement.getReconciliationStatus() ===
          BankStatementStatus.RECONCILED &&
        statement.getFinancialRecordId() === request.financialRecordId
      ) {
        return
      }

      statement.reconcile(request.financialRecordId)

      await this.bankStatementRepository.updateStatus(
        statement.getBankStatementId(),
        BankStatementStatus.RECONCILED,
        request.financialRecordId,
        transaction
      )

      await this.updateFinancialRecord.execute(
        {
          financialRecord: {
            ...financialRecord.toPrimitives(),
            id: financialRecord.getId(),
          },
          status: FinancialRecordStatus.RECONCILED,
        },
        undefined,
        transaction
      )
    })
  }
}
