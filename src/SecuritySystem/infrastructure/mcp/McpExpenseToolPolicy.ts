import { defineMcpToolRequirement } from "../../applications/mcp/AuthorizeMcpTool"

export const MCP_EXPENSE_TOOL_POLICY = defineMcpToolRequirement({
  scope: "mcp:expense:prepare",
  permissionsAnyOf: ["financial_records:create"],
})
