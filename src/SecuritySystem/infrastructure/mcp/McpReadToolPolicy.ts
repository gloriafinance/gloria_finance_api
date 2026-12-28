import { defineMcpToolRequirement } from "../../applications/mcp/AuthorizeMcpTool"

// Fixed, granular OAuth scopes and exact ERP RBAC policies. Defining a
// policy does not register a tool, confer a role, or expand consent.
export const MCP_READ_TOOL_POLICIES = Object.freeze({
  churchContext: defineMcpToolRequirement({
    scope: "mcp:church:read",
    permissionsAnyOf: ["church:search"],
  }),
  balances: defineMcpToolRequirement({
    scope: "mcp:balances:read",
    permissionsAnyOf: [
      "financial_configuration:availability_accounts",
      "financial_configuration:read_availability_accounts",
    ],
  }),
  summary: defineMcpToolRequirement({
    scope: "mcp:summary:read",
    permissionsAnyOf: ["reports:income_statements"],
  }),
  records: defineMcpToolRequirement({
    scope: "mcp:records:read",
    permissionsAnyOf: ["financial_records:read"],
  }),
  agenda: defineMcpToolRequirement({
    scope: "mcp:agenda:read",
    permissionsAnyOf: ["schedule:read", "schedule:configure"],
  }),
  cashflow: defineMcpToolRequirement({
    scope: "mcp:cashflow:read",
    permissionsAnyOf: ["financial_records:reports"],
  }),
})

export const MCP_READ_SCOPES = Object.freeze(
  Object.values(MCP_READ_TOOL_POLICIES).map((policy) => policy.scope)
)
