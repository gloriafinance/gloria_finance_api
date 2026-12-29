import { defineMcpToolRequirement } from "../../applications/mcp/AuthorizeMcpTool"

export const MCP_INCOME_TOOL_POLICY = defineMcpToolRequirement({
  scope: "mcp:income:prepare",
  permissionsAnyOf: ["financial_records:create"],
})

export const MCP_INCOME_RECORD_TOOL_POLICY = defineMcpToolRequirement({
  scope: "mcp:income:record",
  permissionsAnyOf: ["financial_records:create"],
})

export const MCP_INCOME_BANK_TOOL_POLICY = defineMcpToolRequirement({
  scope: "mcp:income:bank",
  permissionsAnyOf: ["financial_records:create"],
})
