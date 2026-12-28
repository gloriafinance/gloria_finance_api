import { FinancialMonthValidator } from "@/ConsolidatedFinancial/applications/FinancialMonthValidator"
import { FinancialYearMongoRepository } from "@/ConsolidatedFinancial/infrastructure"
import {
  AvailabilityAccountMongoRepository,
  FinancialConceptMongoRepository,
  FinancialConfigurationMongoRepository,
} from "@/FinanceConfig/infrastructure/presistence"
import { ListMcpPurchaseOptions } from "@/Purchases/applications/ListMcpPurchaseOptions"
import { PrepareMcpPurchase } from "@/Purchases/applications/PrepareMcpPurchase"
import { GetMcpPurchaseOperationStatus } from "@/Purchases/applications/GetMcpPurchaseOperationStatus"
import { McpPurchaseOperationMongoRepository } from "@/Purchases/infrastructure/persistence/McpPurchaseOperationMongoRepository"
import {
  createPurchaseOptionsTool,
  createPreparePurchaseTool,
  createPurchaseOperationStatusTool,
} from "./McpPurchaseTools"

export function createGloriaMcpPurchaseCatalog(confirmationPage: URL) {
  const accounts = AvailabilityAccountMongoRepository.getInstance()
  const concepts = FinancialConceptMongoRepository.getInstance()
  const configuration = FinancialConfigurationMongoRepository.getInstance()
  const operations = McpPurchaseOperationMongoRepository.getInstance()
  return Object.freeze([
    createPurchaseOptionsTool(
      new ListMcpPurchaseOptions(accounts, concepts, configuration)
    ),
    createPreparePurchaseTool(
      new PrepareMcpPurchase(
        accounts,
        concepts,
        configuration,
        new FinancialMonthValidator(FinancialYearMongoRepository.getInstance()),
        operations
      ),
      confirmationPage
    ),
    createPurchaseOperationStatusTool(
      new GetMcpPurchaseOperationStatus(operations)
    ),
  ])
}
