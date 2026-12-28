import { FindChurchById } from "@/Church/applications/church/FindChurchById"
import { ChurchMongoRepository } from "@/Church/infrastructure/persistence/ChurchMongoRepository"
import { SearchAvailabilityAccountByChurchId } from "@/FinanceConfig/applications/availabilityAccount/SearchAvailabilityAccountByChurchId"
import { AvailabilityAccountMongoRepository } from "@/FinanceConfig/infrastructure/presistence/AvailabilityAccountMongoRepository"
import { FetchingFinanceRecord } from "@/Financial/applications/financeRecord/FetchingFinanceRecord"
import { FinanceRecordMongoRepository } from "@/Financial/infrastructure/persistence/FinanceRecordMongoRepository"
import { AvailabilityAccountMasterMongoRepository } from "@/Financial/infrastructure/persistence/AvailabilityAccountMasterMongoRepository"
import { CostCenterMasterMongoRepository } from "@/Financial/infrastructure/persistence/CostCenterMasterMongoRepository"
import { IncomeStatement } from "@/Reports/applications/IncomeStatement"
import { CashFlow } from "@/Reports/applications/CashFlow"
import { CashFlowMongoRepository } from "@/Reports/infrastructure/persistence/CashFlowMongoRepository"
import { ListUpcomingScheduleEvents } from "@/Schedule/application/ListUpcomingScheduleEvents"
import { ScheduleEventMongoRepository } from "@/Schedule/infrastructure/persistence/ScheduleEventMongoRepository"
import { createChurchContextTool } from "./ChurchContextTool"
import {
  createAccountBalancesTool,
  createFinancialSummaryTool,
  createFinancialRecordsTool,
  createCashFlowTool,
} from "./FinancialReadTools"
import { createUpcomingEventsTool } from "./UpcomingEventsTool"
import type { McpToolRegistration } from "./McpToolRegistry"
import { MCP_READ_SCOPES } from "./McpReadToolPolicy"

// Explicit OAuth capability set for this candidate, not consent or RBAC.
export const MCP_READ_OAUTH_SCOPES = Object.freeze([
  ...MCP_READ_SCOPES,
  "offline_access",
])

/** Compose the six real read registrations, without opening a listener or a DB. */
export function createGloriaMcpReadCatalog(): readonly McpToolRegistration[] {
  const churches = ChurchMongoRepository.getInstance()
  const records = FinanceRecordMongoRepository.getInstance()
  return Object.freeze([
    createChurchContextTool(new FindChurchById(churches)),
    createAccountBalancesTool(
      new SearchAvailabilityAccountByChurchId(
        AvailabilityAccountMongoRepository.getInstance()
      )
    ),
    createFinancialSummaryTool(
      new IncomeStatement(
        records,
        CostCenterMasterMongoRepository.getInstance(),
        AvailabilityAccountMasterMongoRepository.getInstance(),
        churches
      )
    ),
    createFinancialRecordsTool(new FetchingFinanceRecord(records)),
    createUpcomingEventsTool(
      new ListUpcomingScheduleEvents(ScheduleEventMongoRepository.getInstance())
    ),
    createCashFlowTool(new CashFlow(CashFlowMongoRepository.getInstance())),
  ])
}
