import {
  BaseServerService,
  type BunWebSocketAdapterOptions,
  type ServerInstance,
} from "bun-platform-kit"
import { z } from "zod"
import { McpHttpBoundary, type McpHttpBoundaryConfig } from "./McpHttpBoundary"
import {
  mcpOAuthConfigSchema,
  type McpOAuthConfig,
} from "../oauth/McpOAuthConfig"
import { MCP_EXPENSE_TOOL_POLICY } from "./McpExpenseToolPolicy"
import { MCP_EXPENSE_RECORD_TOOL_POLICY } from "./McpExpenseRecordToolPolicy"
import {
  MCP_PURCHASE_TOOL_POLICY,
  MCP_PURCHASE_RECORD_TOOL_POLICY,
} from "./McpPurchaseToolPolicy"
import {
  MCP_INCOME_TOOL_POLICY,
  MCP_INCOME_RECORD_TOOL_POLICY,
  MCP_INCOME_BANK_TOOL_POLICY,
} from "./McpIncomeToolPolicy"
import {
  createGloriaMcpReadCatalog,
  MCP_READ_OAUTH_SCOPES,
} from "./GloriaMcpReadCatalog"

import { MCP_AGENDA_CREATE_POLICY } from "./McpAgendaToolPolicy"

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
  if (!URL.canParse(value))
    throw new Error(name + " must be a valid HTTPS origin")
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

/** Also used by the private preregistration CLI, before a verifier exists. */
export function readMcpOAuthConfig(): McpOAuthConfig {
  const publicOrigin = origin("MCP_PUBLIC_ORIGIN")
  const scopes = [...MCP_READ_OAUTH_SCOPES]
  if (readFlag("MCP_INCOME_ENABLED", false))
    scopes.push(
      MCP_INCOME_TOOL_POLICY.scope,
      MCP_INCOME_RECORD_TOOL_POLICY.scope,
      MCP_INCOME_BANK_TOOL_POLICY.scope
    )
  if (readFlag("MCP_EXPENSE_ENABLED", false))
    scopes.push(
      MCP_EXPENSE_TOOL_POLICY.scope,
      MCP_EXPENSE_RECORD_TOOL_POLICY.scope
    )
  if (readFlag("MCP_PURCHASE_ENABLED", false))
    scopes.push(
      MCP_PURCHASE_TOOL_POLICY.scope,
      MCP_PURCHASE_RECORD_TOOL_POLICY.scope
    )
  if (readFlag("MCP_AGENDA_ENABLED", false))
    scopes.push(MCP_AGENDA_CREATE_POLICY.scope)
  const erpMongoUri = required("MONGO_URI")
  const parsed = mcpOAuthConfigSchema.safeParse({
    mongoUri:
      process.env.MCP_OAUTH_MONGO_URI === undefined
        ? erpMongoUri
        : required("MCP_OAUTH_MONGO_URI"),
    issuer: publicOrigin + "/oauth",
    resource: publicOrigin + "/mcp",
    loginPage: publicOrigin + "/login",
    consentPage: publicOrigin + "/consent",
    secret: required("MCP_OAUTH_SECRET"),
    scopes,
    operatorUserIds: list("MCP_OPERATOR_USER_IDS", true),
  })
  if (!parsed.success) throw new Error("Invalid MCP OAuth configuration")
  return parsed.data
}

/** Validate the entire enabled configuration before touching Mongo or listening. */
export function readMcpRuntimeConfig(): McpHttpBoundaryConfig | undefined {
  if (!readFlag("MCP_ENABLED", false)) return undefined
  const oauth = readMcpOAuthConfig()
  const publicOrigin = new URL(oauth.resource).origin
  const browserOrigins = list("MCP_BROWSER_ORIGINS", false)
  if (
    browserOrigins.some(
      (value) =>
        !URL.canParse(value) ||
        new URL(value).protocol !== "https:" ||
        new URL(value).origin !== value
    )
  )
    throw new Error("Invalid MCP_BROWSER_ORIGINS")
  return {
    oauth,
    connectionsPage: publicOrigin + "/connections",
    ...(oauth.scopes.includes(MCP_INCOME_TOOL_POLICY.scope) && {
      incomeConfirmationPage: publicOrigin + "/income-confirmation",
    }),
    ...(oauth.scopes.includes(MCP_EXPENSE_TOOL_POLICY.scope) && {
      expenseConfirmationPage: publicOrigin + "/expense-confirmation",
    }),
    ...(oauth.scopes.includes(MCP_PURCHASE_TOOL_POLICY.scope) && {
      purchaseConfirmationPage: publicOrigin + "/purchase-confirmation",
    }),
    verifier: {
      clientId: required("MCP_VERIFIER_CLIENT_ID"),
      clientSecret: required("MCP_VERIFIER_CLIENT_SECRET"),
    },
    browserOrigins,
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
    config: McpHttpBoundaryConfig,
    socketOptions: BunWebSocketAdapterOptions
  ): Promise<McpRuntimeService> {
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
          this.#socketOptions.beforeFetch(request, server, next)
        ),
    }
  }

  async start(_server: ServerInstance): Promise<void> {}

  override async stop(): Promise<void> {
    await this.#boundary.close()
  }
}
