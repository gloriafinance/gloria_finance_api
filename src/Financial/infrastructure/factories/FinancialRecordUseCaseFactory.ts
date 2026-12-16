import { FinancialYearMongoRepository } from "@/ConsolidatedFinancial/infrastructure"
import {
  BankMongoRepository,
  MovementBankMongoRepository,
} from "@/Banking/infrastructure/persistence"
import { AvailabilityAccountMongoRepository } from "@/FinanceConfig/infrastructure/presistence/AvailabilityAccountMongoRepository"
import { FinancialConfigurationMongoRepository } from "@/FinanceConfig/infrastructure/presistence/FinancialConfigurationMongoRepository"
import { AvailabilityAccountMasterMongoRepository } from "@/Financial/infrastructure/persistence/AvailabilityAccountMasterMongoRepository"
import { CostCenterMasterMongoRepository } from "@/Financial/infrastructure/persistence/CostCenterMasterMongoRepository"
import { FinanceRecordMongoRepository } from "@/Financial/infrastructure/persistence/FinanceRecordMongoRepository"
import { OnlineContributionsMongoRepository } from "@/Financial/infrastructure/persistence/OnlineContributionsMongoRepository"
import { RecurringPaymentsMongoRepository } from "@/Financial/infrastructure/persistence/RecurringPaymentsMongoRepository"
import { ApplyFinancialRecordEffects } from "@/Financial/applications/financeRecord/ApplyFinancialRecordEffects"
import { CreateFinancialRecord } from "@/Financial/applications/financeRecord/CreateFinancialRecord"
import { UpdateFinancialRecord } from "@/Financial/applications/financeRecord/UpdateFinancialRecord"
import { CancelFinancialRecord } from "@/Financial/applications/financeRecord/CancelFinancialRecord"
import type { IQueueService } from "@/package/queue/domain"

export function createApplyFinancialRecordEffects(): ApplyFinancialRecordEffects {
  return new ApplyFinancialRecordEffects(
    AvailabilityAccountMongoRepository.getInstance(),
    AvailabilityAccountMasterMongoRepository.getInstance(),
    FinancialConfigurationMongoRepository.getInstance(),
    CostCenterMasterMongoRepository.getInstance(),
    MovementBankMongoRepository.getInstance(),
    BankMongoRepository.getInstance()
  )
}

export function createCreateFinancialRecord(): CreateFinancialRecord {
  return new CreateFinancialRecord(
    FinancialYearMongoRepository.getInstance(),
    FinanceRecordMongoRepository.getInstance(),
    createApplyFinancialRecordEffects(),
    RecurringPaymentsMongoRepository.getInstance()
  )
}

export function createUpdateFinancialRecord(): UpdateFinancialRecord {
  return new UpdateFinancialRecord(
    FinancialYearMongoRepository.getInstance(),
    FinanceRecordMongoRepository.getInstance(),
    AvailabilityAccountMongoRepository.getInstance(),
    createApplyFinancialRecordEffects()
  )
}

export function createCancelFinancialRecord(
  queueService: IQueueService
): CancelFinancialRecord {
  return new CancelFinancialRecord(
    FinancialYearMongoRepository.getInstance(),
    FinanceRecordMongoRepository.getInstance(),
    AvailabilityAccountMongoRepository.getInstance(),
    queueService,
    OnlineContributionsMongoRepository.getInstance(),
    createApplyFinancialRecordEffects()
  )
}
