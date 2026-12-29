import { defineMcpToolRequirement } from "../../applications/mcp/AuthorizeMcpTool"

export const MCP_PURCHASE_TOOL_POLICY = defineMcpToolRequirement({
  scope: "mcp:purchase:prepare",
  permissionsAnyOf: ["purchases:manage"],
})

export const MCP_PURCHASE_RECORD_TOOL_POLICY = defineMcpToolRequirement({
  scope: "mcp:purchase:record",
  permissionsAnyOf: ["purchases:manage"],
})
