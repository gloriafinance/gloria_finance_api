import { BankStatementReconciler } from "@/Banking/applications"
import {
  BankMongoRepository,
  BankStatementMongoRepository,
} from "@/Banking/infrastructure/persistence"
import { ImportBankStatementJob } from "@/Banking/infrastructure/jobs/ImportBankStatement.job"
import { BankStatementParserFactory } from "@/Banking/infrastructure/parsers/BankStatementParserFactory"
import { QueueService } from "@/Shared/infrastructure"
import type { IListQueue } from "@/package/queue/domain"
import type { UpdateFinancialRecord } from "@/Financial/applications/financeRecord/UpdateFinancialRecord"
import { FinanceRecordMongoRepository } from "@/Financial/infrastructure/persistence/FinanceRecordMongoRepository"

type BankingQueueDeps = {
  updateFinancialRecord: UpdateFinancialRecord
}

export const BankingQueue = ({
  updateFinancialRecord,
}: BankingQueueDeps): IListQueue[] => [
  {
    name: ImportBankStatementJob.name,
    useClass: ImportBankStatementJob,
    inject: [
      BankStatementParserFactory.getInstance(),
      BankStatementMongoRepository.getInstance(),
      new BankStatementReconciler(
        BankStatementMongoRepository.getInstance(),
        FinanceRecordMongoRepository.getInstance(),
        updateFinancialRecord
      ),
      QueueService.getInstance(),
    ],
  },
]
