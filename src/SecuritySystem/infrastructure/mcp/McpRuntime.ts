import { BaseServerService, type BunWebSocketAdapterOptions, type ServerInstance } from "bun-platform-kit"
import { z } from "zod"
import {
  McpHttpBoundary,
  type McpHttpBoundaryConfig,
} from "./McpHttpBoundary"
import { MCP_INCOME_TOOL_POLICY } from "./McpIncomeToolPolicy"
import {
  createGloriaMcpReadCatalog,
  MCP_READ_OAUTH_SCOPES,
} from "./GloriaMcpReadCatalog"

const flag = z.enum(["true", "false"])

function readFlag(name: string, fallback: boolean): boolean {
  const value = process.env[name]
  if (value === undefined) return fallback
  const parsed = flag.safeParse(value)
  if (!parsed.success) throw new Error(name + " must be exactly true or false")
  return parsed.data === "true"
}

function required(name: string): string {
  const value = process.env[name]
  if (!value || value.trim() !== value) throw new Error(name + " is required")
  return value
}

function list(name: string, requiredValue: boolean): string[] {
  const value = process.env[name]
  if (!value) {
    if (requiredValue) throw new Error(name + " is required")
    return []
  }
  const values = value.split(",")
  if (
    values.some((item) => !item || item.trim() !== item) ||
    new Set(values).size !== values.length
  )
    throw new Error(name + " contains invalid or duplicated values")
  return values
}

function origin(name: string): string {
  const value = required(name)
  if (!URL.canParse(value)) throw new Error(name + " must be a valid HTTPS origin")
  const parsed = new URL(value)
  if (
    parsed.protocol !== "https:" ||
    parsed.origin !== value ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash
  )
    throw new Error(name + " must be an HTTPS origin without a path")
  return value
}

function configFromEnvironment(): McpHttpBoundaryConfig {
  const publicOrigin = origin("MCP_PUBLIC_ORIGIN")
  const income = readFlag("MCP_INCOME_ENABLED", false)
  const scopes = [...MCP_READ_OAUTH_SCOPES]
  if (income) scopes.push(MCP_INCOME_TOOL_POLICY.scope)
  const mongoUri = process.env.MCP_OAUTH_MONGO_URI || process.env.MONGO_URI
  if (!mongoUri) throw new Error("MONGO_URI is required when MCP is enabled")
  const verifierClientId = required("MCP_VERIFIER_CLIENT_ID")
  const verifierClientSecret = required("MCP_VERIFIER_CLIENT_SECRET")
  return {
    oauth: {
      mongoUri,
      issuer: publicOrigin + "/oauth",
      resource: publicOrigin + "/mcp",
      loginPage: publicOrigin + "/login",
      consentPage: publicOrigin + "/consent",
      secret: required("MCP_OAUTH_SECRET"),
      scopes,
      operatorUserIds: list("MCP_OPERATOR_USER_IDS", true),
    },
    connectionsPage: publicOrigin + "/connections",
    ...(income && {
      incomeConfirmationPage: publicOrigin + "/income-confirmation",
    }),
    verifier: {
      clientId: verifierClientId,
      clientSecret: verifierClientSecret,
    },
    browserOrigins: list("MCP_BROWSER_ORIGINS", false),
  }
}

/** Production composition is opt-in and does not create a listener by itself. */
export class McpRuntimeService extends BaseServerService {
  name = "McpRuntimeService"
  #boundary: McpHttpBoundary
  #socketOptions: BunWebSocketAdapterOptions

  private constructor(
    boundary: McpHttpBoundary,
    socketOptions: BunWebSocketAdapterOptions
  ) {
    super()
    this.#boundary = boundary
    this.#socketOptions = socketOptions
  }

  static async open(
    socketOptions: BunWebSocketAdapterOptions
  ): Promise<McpRuntimeService | undefined> {
    if (!readFlag("MCP_ENABLED", false)) return undefined
    const config = configFromEnvironment()
    const boundary = await McpHttpBoundary.open(
      config,
      createGloriaMcpReadCatalog()
    )
    return new McpRuntimeService(boundary, socketOptions)
  }

  getAdapterOptions(): BunWebSocketAdapterOptions {
    return {
      ...this.#socketOptions,
      beforeFetch: (request, server, next) =>
        this.#boundary.fetch(request, server, () =>
          this.#socketOptions.beforeFetch
            ? this.#socketOptions.beforeFetch(request, server, next)
            : next()
        ),
    }
  }

  async start(_server: ServerInstance): Promise<void> {}

  override async stop(): Promise<void> {
    await this.#boundary.close()
  }
}
