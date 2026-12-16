import {
  AvailabilityAccountMongoRepository,
  CostCenterMasterMongoRepository,
  FinanceRecordMongoRepository,
  RecurringPaymentsMongoRepository,
} from "./persistence"
import {
  CreateFinancialRecordJob,
  RebuildAvailabilityMasterAccountJob,
  RebuildCostCenterMasterJob,
  UpdateFinancialRecordJob,
} from "../applications"
import { QueueService, StorageProviderService } from "@/Shared/infrastructure"
import { FinancialYearMongoRepository } from "@/ConsolidatedFinancial/infrastructure"
import { AvailabilityAccountMasterMongoRepository } from "@/Financial/infrastructure/persistence/AvailabilityAccountMasterMongoRepository"
import type { IListQueue } from "@/package/queue/domain"
import { CloseFinancialMonth } from "@/Financial/infrastructure/jobs"
import { NotifyRecurringPaymentDue } from "@/Financial/applications/jobs/NotifyRecurringPaymentDue.job"
import { ChurchMongoRepository } from "@/Church/infrastructure"
import {
  UserAssignmentMongoRepository,
  UserMongoRepository,
} from "@/SecuritySystem/infrastructure"
import { CacheProviderService } from "@/Shared/infrastructure/services/CacheProvider.service"
import {
  createApplyFinancialRecordEffects,
  createCreateFinancialRecord,
} from "@/Financial/infrastructure/factories/FinancialRecordUseCaseFactory"

export const FinancialQueue = (): IListQueue[] => [
  {
    name: RebuildCostCenterMasterJob.name,
    useClass: RebuildCostCenterMasterJob,
    inject: [CostCenterMasterMongoRepository.getInstance()],
  },
  {
    name: RebuildAvailabilityMasterAccountJob.name,
    useClass: RebuildAvailabilityMasterAccountJob,
    inject: [AvailabilityAccountMasterMongoRepository.getInstance()],
  },
  {
    name: CreateFinancialRecordJob.name,
    useClass: CreateFinancialRecordJob,
    inject: [
      createCreateFinancialRecord(),
      StorageProviderService.getInstance(),
    ],
  },
  {
    name: UpdateFinancialRecordJob.name,
    useClass: UpdateFinancialRecordJob,
    inject: [
      FinancialYearMongoRepository.getInstance(),
      FinanceRecordMongoRepository.getInstance(),
      AvailabilityAccountMongoRepository.getInstance(),
      createApplyFinancialRecordEffects(),
    ],
    delay: 3,
  },
  {
    name: "CloseFinancialMonth",
    useClass: CloseFinancialMonth,
    scheduler: {
      pattern: "30 23 * * *",
      tz: "America/Sao_Paulo",
    },
  },
  {
    name: NotifyRecurringPaymentDue.name,
    useClass: NotifyRecurringPaymentDue,
    inject: [
      ChurchMongoRepository.getInstance(),
      RecurringPaymentsMongoRepository.getInstance(),
      FinanceRecordMongoRepository.getInstance(),
      UserAssignmentMongoRepository.getInstance(),
      UserMongoRepository.getInstance(),
      QueueService.getInstance(),
      CacheProviderService.getInstance(),
    ],
    scheduler: {
      pattern: "0 9 * * *",
      tz: "America/Sao_Paulo",
    },
  },
]
