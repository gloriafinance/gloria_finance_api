import { FinancialMonthValidator } from "@/ConsolidatedFinancial/applications/FinancialMonthValidator"
import { FinancialYearMongoRepository } from "@/ConsolidatedFinancial/infrastructure"
import { AvailabilityAccountMongoRepository } from "@/FinanceConfig/infrastructure/presistence/AvailabilityAccountMongoRepository"
import { FinancialConceptMongoRepository } from "@/FinanceConfig/infrastructure/presistence/FinancialConceptMongoRepository"
import { FinancialConfigurationMongoRepository } from "@/FinanceConfig/infrastructure/presistence/FinancialConfigurationMongoRepository"
import { ListMcpExpenseOptions } from "@/Financial/applications/financeRecord/ListMcpExpenseOptions"
import { PrepareMcpExpense } from "@/Financial/applications/financeRecord/PrepareMcpExpense"
import { GetMcpExpenseOperationStatus } from "@/Financial/applications/financeRecord/GetMcpExpenseOperationStatus"
import { McpExpenseOperationMongoRepository } from "@/Financial/infrastructure/persistence/McpExpenseOperationMongoRepository"
import {
  createExpenseOptionsTool,
  createPrepareExpenseTool,
  createExpenseOperationStatusTool,
} from "./McpExpenseTools"
import { MCP_EXPENSE_TOOL_POLICY } from "./McpExpenseToolPolicy"
import type { McpToolRegistration } from "./McpToolRegistry"

export const MCP_EXPENSE_OAUTH_SCOPES = Object.freeze([
  MCP_EXPENSE_TOOL_POLICY.scope,
  "offline_access",
])

/** Opt-in candidate only. Does not add routes or change the six read tools. */
export function createGloriaMcpExpenseCatalog(
  confirmationPage: URL
): readonly McpToolRegistration[] {
  const accounts = AvailabilityAccountMongoRepository.getInstance()
  const concepts = FinancialConceptMongoRepository.getInstance()
  const configuration = FinancialConfigurationMongoRepository.getInstance()
  const operations = McpExpenseOperationMongoRepository.getInstance()
  return Object.freeze([
    createExpenseOptionsTool(
      new ListMcpExpenseOptions(accounts, concepts, configuration)
    ),
    createPrepareExpenseTool(
      new PrepareMcpExpense(
        accounts,
        concepts,
        configuration,
        new FinancialMonthValidator(FinancialYearMongoRepository.getInstance()),
        operations
      ),
      confirmationPage
    ),
    createExpenseOperationStatusTool(
      new GetMcpExpenseOperationStatus(operations)
    ),
  ])
}
