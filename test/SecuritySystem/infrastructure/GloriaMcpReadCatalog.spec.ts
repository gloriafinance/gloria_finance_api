import { describe, expect, it, spyOn } from "bun:test"
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client"
import { McpServer } from "@modelcontextprotocol/server"
import { createMcpHttpTransport } from "@/Shared/infrastructure/mcp/McpHttpTransport"
import { MongoClientFactory } from "@abejarano/ts-mongodb-criteria"
import {
  createGloriaMcpReadCatalog,
  MCP_READ_OAUTH_SCOPES,
} from "@/SecuritySystem/infrastructure/mcp/GloriaMcpReadCatalog"
import {
  MCP_READ_SCOPES,
  MCP_READ_TOOL_POLICIES,
} from "@/SecuritySystem/infrastructure/mcp/McpReadToolPolicy"
import {
  McpHttpBoundary,
  type McpHttpBoundaryConfig,
} from "@/SecuritySystem/infrastructure/mcp/McpHttpBoundary"
import { McpToolRegistry } from "@/SecuritySystem/infrastructure/mcp/McpToolRegistry"
import { McpSecurity } from "@/SecuritySystem/infrastructure/oauth/McpSecurity"

describe("Gloria read catalogue composition", () => {
  it("composes exactly six real immutable registrations and exact OAuth capabilities without IO", () => {
    const connection = spyOn(
      MongoClientFactory,
      "createClient"
    ).mockImplementation(async () => {
      throw new Error("Unexpected Mongo connection in isolated catalogue test")
    })
    try {
      const tools = createGloriaMcpReadCatalog()
      expect(tools.map((tool) => [tool.name, tool.requirement])).toEqual([
        ["get_church_context", MCP_READ_TOOL_POLICIES.churchContext],
        ["get_account_balances", MCP_READ_TOOL_POLICIES.balances],
        ["get_financial_summary", MCP_READ_TOOL_POLICIES.summary],
        ["list_financial_records", MCP_READ_TOOL_POLICIES.records],
        ["list_upcoming_events", MCP_READ_TOOL_POLICIES.agenda],
        ["get_cash_flow", MCP_READ_TOOL_POLICIES.cashflow],
      ])
      expect(tools.map((tool) => tool.requirement.scope)).toEqual(
        MCP_READ_SCOPES
      )
      expect(MCP_READ_OAUTH_SCOPES).toEqual([
        ...MCP_READ_SCOPES,
        "offline_access",
      ])
      expect(Object.isFrozen(MCP_READ_OAUTH_SCOPES)).toBe(true)
      expect(Object.isFrozen(tools)).toBe(true)
      expect(tools.every(Object.isFrozen)).toBe(true)
      expect(new McpToolRegistry(tools, MCP_READ_OAUTH_SCOPES).tools).toEqual(
        tools
      )
      expect(connection).not.toHaveBeenCalled()
    } finally {
      connection.mockRestore()
    }
  })

  for (const version of ["2025-11-25", "2026-07-28"]) {
    it(`serializes explicit annotations for all six real read tools with MCP ${version}`, async () => {
      const tools = createGloriaMcpReadCatalog()
      const auth = {
        token: "synthetic-catalog-token",
        clientId: "synthetic-catalog-client",
        scopes: [...MCP_READ_OAUTH_SCOPES],
      }
      const transport = createMcpHttpTransport(() => {
        const server = new McpServer({ name: "catalog-test", version: "1.0.0" })
        for (const tool of tools)
          tool.register(
            server,
            auth,
            async () => {
              throw new Error("Unexpected tool authorization during discovery")
            },
            async () => {
              throw new Error("Unexpected tool execution during discovery")
            },
            () => {}
          )
        return server
      })
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) =>
          transport.fetch(
            request,
            async () => new Response(null, { status: 404 }),
            { authInfo: auth }
          ),
      })
      const client = new Client(
        { name: "catalog-client", version: "1.0.0" },
        {
          supportedProtocolVersions: [version],
          versionNegotiation: {
            mode: version === "2026-07-28" ? { pin: version } : "legacy",
          },
        }
      )
      try {
        await client.connect(
          new StreamableHTTPClientTransport(
            new URL(`http://127.0.0.1:${server.port}/mcp`)
          )
        )
        const list = await client.listTools()
        expect(list.tools.map((tool) => tool.name)).toEqual(
          tools.map((tool) => tool.name)
        )
        expect(list.tools).toHaveLength(6)
        for (const tool of list.tools)
          expect(tool.annotations).toEqual({
            readOnlyHint: true,
            destructiveHint: false,
            openWorldHint: false,
          })
      } finally {
        await client.close()
        await transport.close()
        await server.stop(true)
      }
    })
  }

  it("refuses any missing tool scope before opening security or connecting to Mongo", async () => {
    const security = spyOn(McpSecurity, "open").mockImplementation(async () => {
      throw new Error(
        "Unexpected security initialization in isolated catalogue test"
      )
    })
    const connection = spyOn(
      MongoClientFactory,
      "createClient"
    ).mockImplementation(async () => {
      throw new Error("Unexpected Mongo connection in isolated catalogue test")
    })
    const config: McpHttpBoundaryConfig = {
      oauth: {
        mongoUri: "mongodb://127.0.0.1:1/synthetic_catalog_test",
        issuer: "https://gloria.example.test/oauth",
        resource: "https://gloria.example.test/mcp",
        loginPage: "https://gloria.example.test/login",
        consentPage: "https://gloria.example.test/consent",
        secret: "synthetic-test-only-secret-never-used",
        operatorUserIds: ["synthetic-operator"],
        scopes: [...MCP_READ_OAUTH_SCOPES],
      },
      verifier: {
        clientId: "synthetic-verifier",
        clientSecret: "synthetic-unused",
      },
      connectionsPage: "https://gloria.example.test/connections",
      browserOrigins: [],
    }
    try {
      for (const missing of MCP_READ_SCOPES) {
        await expect(
          McpHttpBoundary.open(
            {
              ...config,
              oauth: {
                ...config.oauth,
                scopes: config.oauth.scopes.filter(
                  (scope) => scope !== missing
                ),
              },
            },
            createGloriaMcpReadCatalog()
          )
        ).rejects.toThrow("Invalid MCP tool registry")
      }
      await expect(
        McpHttpBoundary.open(
          {
            ...config,
            oauth: { ...config.oauth, scopes: [...MCP_READ_SCOPES] },
          },
          createGloriaMcpReadCatalog()
        )
      ).rejects.toThrow("Invalid MCP boundary config")
      // Interaction pages are exact same-origin paths, never aliases of
      // the resource, issuer, metadata or one another; reject before IO.
      for (const loginPage of [
        config.oauth.consentPage,
        "https://gloria.example.test/",
        "https://gloria.example.test/mcp",
        "https://gloria.example.test/mcp/login",
        "https://gloria.example.test/oauth/gloria/login",
        "https://gloria.example.test/.well-known/oauth-login",
        "https://untrusted.example.test/login",
      ]) {
        await expect(
          McpHttpBoundary.open(
            { ...config, oauth: { ...config.oauth, loginPage } },
            createGloriaMcpReadCatalog()
          )
        ).rejects.toThrow("Invalid MCP boundary origin/path policy")
      }
      for (const connectionsPage of [
        config.oauth.loginPage,
        config.oauth.consentPage,
        "https://gloria.example.test/mcp",
        "https://gloria.example.test/oauth/admin",
        "https://gloria.example.test/.well-known/connections",
        "https://gloria.example.test/connections/",
        "https://untrusted.example.test/connections",
      ])
        await expect(
          McpHttpBoundary.open(
            { ...config, connectionsPage },
            createGloriaMcpReadCatalog()
          )
        ).rejects.toThrow("Invalid MCP boundary origin/path policy")
      await expect(
        McpHttpBoundary.open(
          {
            ...config,
            oauth: {
              ...config.oauth,
              loginPage: config.connectionsPage + "/login",
            },
          },
          createGloriaMcpReadCatalog()
        )
      ).rejects.toThrow("Invalid MCP boundary origin/path policy")
      expect(security).not.toHaveBeenCalled()
      expect(connection).not.toHaveBeenCalled()
    } finally {
      security.mockRestore()
      connection.mockRestore()
    }
  })
})
