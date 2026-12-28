import { describe, expect, it } from "bun:test"
import { z } from "zod"
import {
  defineMcpToolRequirement,
  type McpToolRequirement,
} from "@/SecuritySystem/applications/mcp/AuthorizeMcpTool"
import {
  McpToolRegistration,
  McpToolRegistry,
} from "@/SecuritySystem/infrastructure/mcp/McpToolRegistry"
import {
  MCP_READ_SCOPES,
  MCP_READ_TOOL_POLICIES,
} from "@/SecuritySystem/infrastructure/mcp/McpReadToolPolicy"

describe("Exact server-owned MCP requirements", () => {
  it("defines the six distinct read scopes and exact ERP permission disjunctions", () => {
    expect(MCP_READ_SCOPES).toEqual([
      "mcp:church:read",
      "mcp:balances:read",
      "mcp:summary:read",
      "mcp:records:read",
      "mcp:agenda:read",
      "mcp:cashflow:read",
    ])
    expect(MCP_READ_TOOL_POLICIES).toEqual({
      churchContext: {
        scope: "mcp:church:read",
        permissionsAnyOf: ["church:search"],
      },
      balances: {
        scope: "mcp:balances:read",
        permissionsAnyOf: [
          "financial_configuration:availability_accounts",
          "financial_configuration:read_availability_accounts",
        ],
      },
      summary: {
        scope: "mcp:summary:read",
        permissionsAnyOf: ["reports:income_statements"],
      },
      records: {
        scope: "mcp:records:read",
        permissionsAnyOf: ["financial_records:read"],
      },
      agenda: {
        scope: "mcp:agenda:read",
        permissionsAnyOf: ["schedule:read", "schedule:configure"],
      },
      cashflow: {
        scope: "mcp:cashflow:read",
        permissionsAnyOf: ["financial_records:reports"],
      },
    })
    expect(Object.isFrozen(MCP_READ_SCOPES)).toBe(true)
    expect(Object.isFrozen(MCP_READ_TOOL_POLICIES)).toBe(true)
    for (const policy of Object.values(MCP_READ_TOOL_POLICIES)) {
      expect(Object.isFrozen(policy)).toBe(true)
      expect(Object.isFrozen(policy.permissionsAnyOf)).toBe(true)
    }
  })

  it("copies and freezes each registration policy and rejects unconfigured scope", () => {
    const permissions: [string, ...string[]] = [
      "schedule:read",
      "schedule:configure",
    ]
    const requirement = {
      scope: "mcp:agenda:read",
      permissionsAnyOf: permissions,
    }
    const tool = McpToolRegistration.define({
      name: "test_policy",
      description: "Synthetic policy fixture only",
      inputSchema: z.strictObject({}),
      requirement,
      execute: async () => ({ content: [{ type: "text", text: "synthetic" }] }),
    })
    permissions[0] = "other:read"
    permissions.push("another:read")
    requirement.scope = "other:scope"
    expect(tool.requirement).toEqual(MCP_READ_TOOL_POLICIES.agenda)
    expect(Object.isFrozen(tool.requirement)).toBe(true)
    expect(Object.isFrozen(tool.requirement.permissionsAnyOf)).toBe(true)
    expect(Reflect.set(tool.requirement, "scope", "other:read")).toBe(false)
    expect(
      Reflect.set(tool.requirement.permissionsAnyOf, "0", "other:read")
    ).toBe(false)
    expect(new McpToolRegistry([tool], MCP_READ_SCOPES).tools).toEqual([tool])
    expect(() => new McpToolRegistry([tool], ["offline_access"])).toThrow(
      "Invalid MCP tool registry"
    )
  })

  it("rejects empty, malformed, duplicate, wildcard and legacy permission requirements", () => {
    const invalid: unknown[] = [
      null,
      {},
      { scope: "", permissionsAnyOf: ["schedule:read"] },
      { scope: " ", permissionsAnyOf: ["schedule:read"] },
      { scope: "mcp:*", permissionsAnyOf: ["schedule:read"] },
      { scope: "offline_access", permissionsAnyOf: ["schedule:read"] },
      { scope: 1, permissionsAnyOf: ["schedule:read"] },
      { scope: "mcp:agenda:read", permission: "schedule:read" },
      {
        scope: "mcp:agenda:read",
        permissionsAnyOf: [],
        permission: "schedule:read",
      },
      { scope: "mcp:agenda:read", permissionsAnyOf: [] },
      { scope: "mcp:agenda:read", permissionsAnyOf: ["", "schedule:read"] },
      { scope: "mcp:agenda:read", permissionsAnyOf: [" schedule:read"] },
      { scope: "mcp:agenda:read", permissionsAnyOf: ["schedule:*"] },
      { scope: "mcp:agenda:read", permissionsAnyOf: ["schedule:?"] },
      {
        scope: "mcp:agenda:read",
        permissionsAnyOf: ["schedule:read", "schedule:read"],
      },
      { scope: "mcp:agenda:read", permissionsAnyOf: "schedule:read" },
      { scope: "mcp:agenda:read", permissionsAnyOf: [null] },
      { scope: "mcp:agenda:read", permissionsAnyOf: Array(1) },
    ]
    for (const input of invalid) {
      expect(() =>
        defineMcpToolRequirement(input as McpToolRequirement)
      ).toThrow("Invalid MCP tool requirement")
      expect(() =>
        McpToolRegistration.define({
          name: "test_policy",
          description: "Synthetic",
          inputSchema: z.strictObject({}),
          requirement: input as McpToolRequirement,
          execute: async () => ({ content: [] }),
        })
      ).toThrow("Invalid MCP tool requirement")
    }
  })

  it("rejects tool schemas that declare caller-owned authorization identifiers", () => {
    for (const key of ["churchId", "userId", "grantId", "clientId"]) {
      expect(() =>
        McpToolRegistration.define({
          name: "test_policy",
          description: "Synthetic",
          inputSchema: z.strictObject({ [key]: z.string() }),
          requirement: MCP_READ_TOOL_POLICIES.churchContext,
          execute: async () => ({ content: [] }),
        })
      ).toThrow("MCP tool arguments cannot select authorization context")
    }
  })
})
