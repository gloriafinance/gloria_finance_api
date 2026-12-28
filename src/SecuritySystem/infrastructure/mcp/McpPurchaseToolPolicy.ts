import { defineMcpToolRequirement } from "../../applications/mcp/AuthorizeMcpTool"

export const MCP_PURCHASE_TOOL_POLICY = defineMcpToolRequirement({
  scope: "mcp:purchase:prepare",
  permissionsAnyOf: ["purchases:manage"],
})
