import { defineMcpToolRequirement } from "../../applications/mcp/AuthorizeMcpTool"

/**
 * Separate from preparation: a host must be explicitly granted the ability to
 * record a previously paid expense.  It is never inferred from the prepare
 * scope.
 */
export const MCP_EXPENSE_RECORD_TOOL_POLICY = defineMcpToolRequirement({
  scope: "mcp:expense:record",
  permissionsAnyOf: ["financial_records:create"],
})
