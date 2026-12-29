import { defineMcpToolRequirement } from "../../applications/mcp/AuthorizeMcpTool"

export const MCP_AGENDA_CREATE_POLICY = defineMcpToolRequirement({
  scope: "mcp:agenda:create",
  permissionsAnyOf: ["schedule:configure"],
})
