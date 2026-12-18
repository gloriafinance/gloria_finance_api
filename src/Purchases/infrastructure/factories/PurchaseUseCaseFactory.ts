import { FinancialConceptMongoRepository } from "@/FinanceConfig/infrastructure/presistence"
import { FinancialConfigurationMongoRepository } from "@/FinanceConfig/infrastructure/presistence"
import { AvailabilityAccountMongoRepository } from "@/Financial/infrastructure/persistence"
import { createCreateFinancialRecord } from "@/Financial/infrastructure/factories/FinancialRecordUseCaseFactory"
import { FinanceRecordMongoRepository } from "@/Financial/infrastructure/persistence/FinanceRecordMongoRepository"
import { RecordPurchase } from "@/Purchases/applications/RecordPurchase"
import { PurchaseMongoRepository } from "@/Purchases/infrastructure/persistence/PurchaseMongoRepository"

export function createRecordPurchase(): RecordPurchase {
  return new RecordPurchase(
    PurchaseMongoRepository.getInstance(),
    AvailabilityAccountMongoRepository.getInstance(),
    FinancialConfigurationMongoRepository.getInstance(),
    FinancialConceptMongoRepository.getInstance(),
    createCreateFinancialRecord(),
    FinanceRecordMongoRepository.getInstance()
  )
}
