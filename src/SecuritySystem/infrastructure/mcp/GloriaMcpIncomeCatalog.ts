import { FinancialMonthValidator } from "@/ConsolidatedFinancial/applications/FinancialMonthValidator"
import { FinancialYearMongoRepository } from "@/ConsolidatedFinancial/infrastructure"
import { AvailabilityAccountMongoRepository } from "@/FinanceConfig/infrastructure/presistence/AvailabilityAccountMongoRepository"
import { FinancialConceptMongoRepository } from "@/FinanceConfig/infrastructure/presistence/FinancialConceptMongoRepository"
import { ListMcpIncomeOptions } from "@/Financial/applications/financeRecord/ListMcpIncomeOptions"
import { PrepareMcpIncome } from "@/Financial/applications/financeRecord/PrepareMcpIncome"
import { GetMcpIncomeOperationStatus } from "@/Financial/applications/financeRecord/GetMcpIncomeOperationStatus"
import { McpIncomeOperationMongoRepository } from "@/Financial/infrastructure/persistence/McpIncomeOperationMongoRepository"
import {
  createIncomeOptionsTool,
  createPrepareIncomeTool,
  createIncomeOperationStatusTool,
} from "./McpIncomeTools"
import { MCP_INCOME_TOOL_POLICY } from "./McpIncomeToolPolicy"
import type { McpToolRegistration } from "./McpToolRegistry"

export const MCP_INCOME_OAUTH_SCOPES = Object.freeze([
  MCP_INCOME_TOOL_POLICY.scope,
  "offline_access",
])

/** Opt-in candidate only. Does not add routes or change the six read tools. */
export function createGloriaMcpIncomeCatalog(
  confirmationPage: URL
): readonly McpToolRegistration[] {
  const accounts = AvailabilityAccountMongoRepository.getInstance()
  const concepts = FinancialConceptMongoRepository.getInstance()
  const operations = McpIncomeOperationMongoRepository.getInstance()
  return Object.freeze([
    createIncomeOptionsTool(new ListMcpIncomeOptions(accounts, concepts)),
    createPrepareIncomeTool(
      new PrepareMcpIncome(
        accounts,
        concepts,
        new FinancialMonthValidator(FinancialYearMongoRepository.getInstance()),
        operations
      ),
      confirmationPage
    ),
    createIncomeOperationStatusTool(
      new GetMcpIncomeOperationStatus(operations)
    ),
  ])
}
