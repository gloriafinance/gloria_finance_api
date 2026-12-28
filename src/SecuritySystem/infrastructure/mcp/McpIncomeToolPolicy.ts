import { defineMcpToolRequirement } from "../../applications/mcp/AuthorizeMcpTool"

export const MCP_INCOME_TOOL_POLICY = defineMcpToolRequirement({
  scope: "mcp:income:prepare",
  permissionsAnyOf: ["financial_records:create"],
})
