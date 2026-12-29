import { MCP_AGENDA_CREATE_POLICY } from "./McpAgendaToolPolicy"
import { purchaseConfirmationPage } from "./McpPurchaseConfirmationPage"
import {
  MCP_PURCHASE_TOOL_POLICY,
  MCP_PURCHASE_RECORD_TOOL_POLICY,
} from "./McpPurchaseToolPolicy"
import { McpPurchaseOperationError } from "../../domain/exceptions/McpPurchaseOperationError"
import { randomUUID } from "node:crypto"
import { z } from "zod"
import { APIError } from "better-auth/api"
import { connectionsPage } from "./McpConnectionsPage"
import { expenseConfirmationPage } from "./McpExpenseConfirmationPage"
import { MCP_EXPENSE_TOOL_POLICY } from "./McpExpenseToolPolicy"
import { McpExpenseOperationError } from "@/SecuritySystem/domain/exceptions/McpExpenseOperationError"
import { matchesMcpReceiptMedia } from "./McpReceiptMedia"
import { incomeConfirmationPage } from "./McpIncomeConfirmationPage"
import {
  MCP_INCOME_TOOL_POLICY,
  MCP_INCOME_RECORD_TOOL_POLICY,
  MCP_INCOME_BANK_TOOL_POLICY,
} from "./McpIncomeToolPolicy"
import { McpIncomeOperationError } from "@/Financial/domain/exceptions/McpIncomeOperationError"
import { DomainException } from "@/Shared/domain/exceptions/domain-exception"
import { isMcpGrantId } from "../../domain/McpGrant"
import { operatorLoginBody, readJson } from "../oauth/McpOAuthRequest"
import { interactionPage, interactionErrorPage } from "./McpInteractionPage"
import {
  McpServer,
  OAuthError,
  OAuthErrorCode,
  verifyBearerToken,
  bearerAuthChallengeResponse,
  validateHostHeader,
  validateOriginHeader,
  buildOAuthProtectedResourceMetadata,
  getOAuthProtectedResourceMetadataUrl,
  classifyInboundRequest,
  isJSONRPCRequest,
  isJsonContentType,
  type AuthInfo,
  type CallToolResult,
  type OAuthMetadata,
} from "@modelcontextprotocol/server"
import { Logger } from "@/Shared/adapter/CustomLogger"
import {
  createMcpHttpTransport,
  MCP_HTTP_PATH,
} from "@/Shared/infrastructure/mcp/McpHttpTransport"
import { sameScopes } from "../../domain/McpAuthorizationAttempt"
import { McpAuthorizationError } from "../../domain/exceptions/McpAuthorizationError"
import type { McpToolRequirement } from "../../applications/mcp/AuthorizeMcpTool"
import { McpSecurity } from "../oauth/McpSecurity"
import { MCP_EXPENSE_RECORD_TOOL_POLICY } from "./McpExpenseRecordToolPolicy"
import { mcpOAuthConfigSchema } from "../oauth/McpOAuthConfig"
import {
  MCP_BODY_BYTES,
  OAUTH_BODY_BYTES,
  MCP_REQUEST_TIMEOUT_MS,
  McpHttpInputError,
  McpRateLimit,
  readMcpBody,
  type McpEndpoint,
} from "./McpHttpLimits"
import {
  McpToolDenied,
  McpToolRegistry,
  type McpToolRegistration,
} from "./McpToolRegistry"

const originSchema = z
  .string()
  .refine(
    (value) =>
      URL.canParse(value) &&
      new URL(value).protocol === "https:" &&
      new URL(value).origin === value
  )
const boundarySchema = z.strictObject({
  oauth: mcpOAuthConfigSchema,
  connectionsPage: mcpOAuthConfigSchema.shape.loginPage,
  expenseConfirmationPage: mcpOAuthConfigSchema.shape.loginPage.optional(),
  purchaseConfirmationPage: mcpOAuthConfigSchema.shape.loginPage.optional(),
  incomeConfirmationPage: mcpOAuthConfigSchema.shape.loginPage.optional(),
  verifier: z.strictObject({
    clientId: z.string().min(1),
    clientSecret: z.string().min(1),
  }),
  browserOrigins: z
    .array(originSchema)
    .refine((values) => new Set(values).size === values.length),
})
export type McpHttpBoundaryConfig = z.infer<typeof boundarySchema>
const AS_ROOT = "/.well-known/oauth-authorization-server"
const ALLOWED_METHODS: Record<McpEndpoint, readonly string[]> = {
  mcp: ["POST", "GET", "DELETE"],
  authorize: ["GET"],
  login: ["POST"],
  consent: ["POST"],
  "login-page": ["GET"],
  "consent-page": ["GET"],
  "connections-page": ["GET"],
  "connections-login": ["POST"],
  "connections-disconnect": ["POST"],
  "expense-page": ["GET"],
  "expense-confirm": ["POST"],
  "expense-cancel": ["POST"],
  "purchase-page": ["GET"],
  "purchase-confirm": ["POST"],
  "purchase-cancel": ["POST"],
  "income-page": ["GET"],
  "income-confirm": ["POST"],
  "income-cancel": ["POST"],
  token: ["POST"],
  metadata: ["GET", "HEAD"],
  blocked: [],
}
const disconnectBody = z.strictObject({
  grantId: z.string().refine(isMcpGrantId),
  confirm: z.literal(true),
})
const incomeOperationId = z.uuidv4()
const incomeConfirmBody = z.strictObject({
  operationId: incomeOperationId,
  confirm: z.literal(true),
})
const incomeCancelBody = z.strictObject({
  operationId: incomeOperationId,
  cancel: z.literal(true),
})
function interactionEndpoint(endpoint: McpEndpoint): boolean {
  return (
    endpoint === "login-page" ||
    endpoint === "consent-page" ||
    endpoint === "connections-page" ||
    endpoint === "expense-page" ||
    endpoint === "purchase-page" ||
    endpoint === "income-page"
  )
}
function interactionMutation(endpoint: McpEndpoint): boolean {
  return (
    endpoint === "login" ||
    endpoint === "consent" ||
    endpoint === "connections-login" ||
    endpoint === "connections-disconnect" ||
    endpoint === "expense-confirm" ||
    endpoint === "expense-cancel" ||
    endpoint === "purchase-confirm" ||
    endpoint === "purchase-cancel" ||
    endpoint === "income-confirm" ||
    endpoint === "income-cancel"
  )
}
const MCP_HEADERS = [
  "authorization",
  "content-type",
  "accept",
  "mcp-protocol-version",
  "mcp-method",
  "mcp-name",
  "mcp-session-id",
  "last-event-id",
]
const OAUTH_HEADERS = ["content-type", "accept"]
const log = Logger("McpHttpBoundary")
// Fixed event contracts: the sink never accepts a Request, claims or raw errors.
export const mcpHttpAudit = {
  request(event: {
    mcpRequestId: string
    endpoint: McpEndpoint
    status: number
    durationMs: number
  }): void {
    log.info("MCP request", event)
  },
  tool(event: {
    mcpRequestId: string
    tool: string
    outcome: "success" | "denied" | "unavailable"
  }): void {
    log.info("MCP tool", event)
  },
}
type VerifiedAccess = NonNullable<
  Awaited<ReturnType<McpSecurity["verifyAccessToken"]>>
>
type Denial = "scope" | "permission"

function errorResponse(
  status: number,
  error: string,
  headers?: Record<string, string>
): Response {
  return Response.json({ error }, { status, headers })
}
function rateResponse() {
  return errorResponse(429, "rate_limited", { "Retry-After": "60" })
}
function invalidToken() {
  return new OAuthError(OAuthErrorCode.InvalidToken, "Invalid access token")
}
function classifyTools(
  request: Request,
  body: unknown
): { list: boolean; calls: string[] } {
  const route = classifyInboundRequest({
    httpMethod: request.method,
    protocolVersionHeader:
      request.headers.get("mcp-protocol-version") ?? undefined,
    mcpMethodHeader: request.headers.get("mcp-method") ?? undefined,
    mcpNameHeader: request.headers.get("mcp-name") ?? undefined,
    body,
  })
  if (route.kind === "reject") return { list: false, calls: [] }
  const messages =
    route.kind === "modern"
      ? route.messageKind === "request" &&
        route.classification.revision === "2026-07-28"
        ? [route.message]
        : []
      : Array.isArray(body)
        ? body
        : [body]
  return {
    list: messages.some(
      (message) => isJSONRPCRequest(message) && message.method === "tools/list"
    ),
    calls: messages.flatMap((message) =>
      isJSONRPCRequest(message) &&
      message.method === "tools/call" &&
      typeof message.params?.name === "string"
        ? [message.params.name]
        : []
    ),
  }
}

function peerAddress(server: unknown, request: Request): string | null {
  if (
    !server ||
    typeof server !== "object" ||
    !("requestIP" in server) ||
    typeof server.requestIP !== "function"
  )
    return null
  const info = server.requestIP(request) as { address?: unknown } | null
  return typeof info?.address === "string" && info.address.length <= 64
    ? info.address
    : null
}
function transportProtocol(server: unknown): string | undefined {
  if (
    server &&
    typeof server === "object" &&
    "url" in server &&
    server.url instanceof URL
  )
    return server.url.protocol
}
function setIdleTimeout(server: unknown, request: Request): void {
  if (
    server &&
    typeof server === "object" &&
    "timeout" in server &&
    typeof server.timeout === "function"
  )
    server.timeout(request, MCP_REQUEST_TIMEOUT_MS / 1000)
}
function canonicalRequest(request: Request, url: URL, body?: string): Request {
  const headers = new Headers(request.headers)
  for (const name of [...headers.keys()])
    if (
      name === "forwarded" ||
      name.startsWith("x-forwarded-") ||
      name === "x-real-ip" ||
      name === "transfer-encoding" ||
      name === "content-length"
    )
      headers.delete(name)
  return new Request(url.href, {
    method: request.method,
    headers,
    ...(body !== undefined && { body }),
    signal: AbortSignal.any([
      request.signal,
      AbortSignal.timeout(MCP_REQUEST_TIMEOUT_MS),
    ]),
  })
}
function allowedOrigin(
  request: Request,
  permitted: readonly string[]
): string | null {
  if (!request.headers.has("origin")) return null
  const origin = request.headers.get("origin")!
  if (
    !validateOriginHeader(
      origin,
      permitted.map((value) => new URL(value).hostname)
    ).ok ||
    !permitted.includes(origin)
  )
    throw new McpHttpInputError(400, "invalid_origin")
  return origin
}
function decorate(
  response: Response,
  origin: string | null,
  page = false
): Response {
  const headers = new Headers(response.headers)
  for (const name of [...headers.keys()])
    if (name.startsWith("access-control-")) headers.delete(name)
  headers.set("Cache-Control", "no-store")
  headers.set("X-Content-Type-Options", "nosniff")
  headers.set("Referrer-Policy", "no-referrer")
  headers.set("X-Frame-Options", "DENY")
  if (!page || !headers.has("Content-Security-Policy"))
    headers.set(
      "Content-Security-Policy",
      page
        ? "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
        : "default-src 'none'"
    )
  if (origin) {
    headers.set("Access-Control-Allow-Origin", origin)
    headers.append("Vary", "Origin")
    headers.set(
      "Access-Control-Expose-Headers",
      "WWW-Authenticate, MCP-Protocol-Version, MCP-Session-Id, Retry-After"
    )
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}
function preflight(
  request: Request,
  endpoint: McpEndpoint,
  origin: string | null
): Response {
  const method = request.headers.get("access-control-request-method")
  const allowed = endpoint === "mcp" ? MCP_HEADERS : OAUTH_HEADERS
  const wanted = (request.headers.get("access-control-request-headers") ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean)
  if (
    !origin ||
    !method ||
    !ALLOWED_METHODS[endpoint].includes(method) ||
    wanted.some((value) => !allowed.includes(value))
  )
    return decorate(errorResponse(403, "invalid_origin"), null)
  // The outer decorator sets the origin; attach the preflight fields after it.
  const response = decorate(new Response(null, { status: 204 }), origin)
  response.headers.set(
    "Access-Control-Allow-Methods",
    ALLOWED_METHODS[endpoint].join(", ")
  )
  response.headers.set("Access-Control-Allow-Headers", allowed.join(", "))
  response.headers.append(
    "Vary",
    "Access-Control-Request-Method, Access-Control-Request-Headers"
  )
  return response
}

/** Internal beforeFetch handler. No production bootstrap. Income routes are explicitly opted in. */
export class McpHttpBoundary {
  #closed = false
  #rate = new McpRateLimit()
  #transport: ReturnType<typeof createMcpHttpTransport>
  #authorized = new WeakMap<
    AuthInfo,
    {
      allowed: ReadonlySet<string>
      stepUp: ReadonlySet<string>
      token: VerifiedAccess
      mcpRequestId: string
    }
  >()
  #resource: URL
  #issuer: URL
  #metadataUrl: string
  #origins: string[]
  #prm: ReturnType<typeof buildOAuthProtectedResourceMetadata>
  #config: McpHttpBoundaryConfig
  #security: McpSecurity
  #registry: McpToolRegistry
  #metadata: OAuthMetadata
  private constructor(
    config: McpHttpBoundaryConfig,
    security: McpSecurity,
    registry: McpToolRegistry,
    metadata: OAuthMetadata
  ) {
    this.#config = config
    this.#security = security
    this.#registry = registry
    this.#metadata = metadata
    this.#resource = new URL(config.oauth.resource)
    this.#issuer = new URL(config.oauth.issuer)
    this.#origins = [
      ...new Set([this.#resource.origin, ...config.browserOrigins]),
    ]
    this.#metadataUrl = getOAuthProtectedResourceMetadataUrl(this.#resource)
    this.#prm = buildOAuthProtectedResourceMetadata({
      oauthMetadata: metadata,
      resourceServerUrl: this.#resource,
      scopesSupported: config.oauth.scopes,
      resourceName: "Gloria Finance MCP",
    })
    this.#transport = createMcpHttpTransport(({ authInfo }) => {
      const authorization = authInfo && this.#authorized.get(authInfo)
      if (!authInfo || !authorization)
        throw new Error("MCP authentication missing")
      const server = new McpServer(
        { name: "gloria-finance", version: "1.0.0" },
        { capabilities: { tools: {} } }
      )
      for (const tool of registry.tools)
        if (
          authorization.allowed.has(tool.name) ||
          authorization.stepUp.has(tool.name)
        )
          tool.register(
            server,
            authInfo,
            (auth, requirement) => this.reauthorize(auth, requirement),
            (work) => this.#security.runAuthorizedTool(work),
            (outcome) =>
              mcpHttpAudit.tool({
                mcpRequestId: authorization.mcpRequestId,
                tool: tool.name,
                outcome,
              }),
            authorization.stepUp.has(tool.name)
              ? this.agendaScopeChallenge()
              : undefined
          )
      return server
    }, MCP_BODY_BYTES)
  }
  static async open(
    input: McpHttpBoundaryConfig,
    tools: readonly McpToolRegistration[]
  ): Promise<McpHttpBoundary> {
    const parsed = boundarySchema.safeParse(input)
    if (!parsed.success) throw new Error("Invalid MCP boundary config")
    const config = parsed.data,
      resource = new URL(config.oauth.resource),
      issuer = new URL(config.oauth.issuer),
      loginPage = new URL(config.oauth.loginPage),
      consentPage = new URL(config.oauth.consentPage),
      managementPage = new URL(config.connectionsPage),
      incomePage = config.incomeConfirmationPage
        ? new URL(config.incomeConfirmationPage)
        : null,
      expensePage = config.expenseConfirmationPage
        ? new URL(config.expenseConfirmationPage)
        : null
    const purchasePage = config.purchaseConfirmationPage
      ? new URL(config.purchaseConfirmationPage)
      : null
    const reservedPage = (path: string) =>
      path === "/" ||
      [MCP_HTTP_PATH, issuer.pathname, "/.well-known"].some(
        (prefix) => path === prefix || path.startsWith(prefix + "/")
      )
    const managementPaths = [
      managementPage.pathname,
      managementPage.pathname + "/login",
      managementPage.pathname + "/disconnect",
    ]
    const incomePaths = incomePage
      ? [
          incomePage.pathname,
          incomePage.pathname + "/confirm",
          incomePage.pathname + "/cancel",
        ]
      : []
    const expensePaths = expensePage
      ? [
          expensePage.pathname,
          expensePage.pathname + "/confirm",
          expensePage.pathname + "/cancel",
        ]
      : []
    const purchasePaths = purchasePage
      ? [
          purchasePage.pathname,
          purchasePage.pathname + "/confirm",
          purchasePage.pathname + "/cancel",
        ]
      : []
    if (
      (config.oauth.scopes.includes(MCP_EXPENSE_RECORD_TOOL_POLICY.scope) &&
        !config.oauth.scopes.includes(MCP_EXPENSE_TOOL_POLICY.scope)) ||
      config.oauth.scopes.includes(MCP_EXPENSE_TOOL_POLICY.scope) !==
        (expensePage !== null) ||
      (expensePage !== null &&
        (expensePage.origin !== issuer.origin ||
          expensePage.pathname.endsWith("/") ||
          expensePaths.some(
            (path) =>
              reservedPage(path) ||
              [
                loginPage.pathname,
                consentPage.pathname,
                ...managementPaths,
                ...incomePaths,
              ].includes(path)
          ))) ||
      (config.oauth.scopes.includes(MCP_PURCHASE_RECORD_TOOL_POLICY.scope) &&
        !config.oauth.scopes.includes(MCP_PURCHASE_TOOL_POLICY.scope)) ||
      config.oauth.scopes.includes(MCP_PURCHASE_TOOL_POLICY.scope) !==
        (purchasePage !== null) ||
      (purchasePage !== null &&
        (purchasePage.origin !== issuer.origin ||
          purchasePage.pathname.endsWith("/") ||
          purchasePaths.some(
            (path) =>
              reservedPage(path) ||
              [
                loginPage.pathname,
                consentPage.pathname,
                ...managementPaths,
                ...incomePaths,
                ...expensePaths,
              ].includes(path)
          ))) ||
      (config.oauth.scopes.includes(MCP_INCOME_BANK_TOOL_POLICY.scope) &&
        !config.oauth.scopes.includes(MCP_INCOME_RECORD_TOOL_POLICY.scope)) ||
      (config.oauth.scopes.includes(MCP_INCOME_RECORD_TOOL_POLICY.scope) &&
        !config.oauth.scopes.includes(MCP_INCOME_TOOL_POLICY.scope)) ||
      config.oauth.scopes.includes(MCP_INCOME_TOOL_POLICY.scope) !==
        (incomePage !== null) ||
      (incomePage !== null &&
        (incomePage.origin !== issuer.origin ||
          incomePage.pathname.endsWith("/") ||
          incomePaths.some(
            (path) =>
              reservedPage(path) ||
              [
                loginPage.pathname,
                consentPage.pathname,
                ...managementPaths,
              ].includes(path)
          ))) ||
      resource.pathname !== MCP_HTTP_PATH ||
      issuer.origin !== resource.origin ||
      issuer.pathname === MCP_HTTP_PATH ||
      issuer.pathname.startsWith(MCP_HTTP_PATH + "/") ||
      issuer.pathname.startsWith("/.well-known") ||
      loginPage.origin !== issuer.origin ||
      consentPage.origin !== issuer.origin ||
      managementPage.origin !== issuer.origin ||
      managementPage.pathname.endsWith("/") ||
      managementPaths.some(
        (path) =>
          reservedPage(path) ||
          [loginPage.pathname, consentPage.pathname].includes(path)
      ) ||
      loginPage.pathname === consentPage.pathname ||
      reservedPage(loginPage.pathname) ||
      reservedPage(consentPage.pathname)
    )
      throw new Error("Invalid MCP boundary origin/path policy")
    const security = await McpSecurity.open(config.oauth)
    try {
      const registry = new McpToolRegistry(
        [
          ...tools,
          ...(config.oauth.scopes.includes(MCP_AGENDA_CREATE_POLICY.scope)
            ? security.agendaTools()
            : []),
          ...(incomePage
            ? security.incomeTools(
                incomePage,
                config.oauth.scopes.includes(
                  MCP_INCOME_RECORD_TOOL_POLICY.scope
                )
              )
            : []),
          ...(purchasePage
            ? security.purchaseTools(
                purchasePage,
                config.oauth.scopes.includes(
                  MCP_PURCHASE_RECORD_TOOL_POLICY.scope
                )
              )
            : []),
        ],
        config.oauth.scopes
      )
      const raw = await security.metadata()
      if (
        raw.issuer !== config.oauth.issuer ||
        raw.authorization_endpoint !==
          config.oauth.issuer + "/oauth2/authorize" ||
        raw.token_endpoint !== config.oauth.issuer + "/oauth2/token" ||
        !raw.scopes_supported ||
        raw.scopes_supported.length !== config.oauth.scopes.length ||
        !config.oauth.scopes.every((scope) =>
          raw.scopes_supported!.includes(scope)
        ) ||
        !raw.grant_types_supported?.includes("authorization_code") ||
        !raw.grant_types_supported.includes("refresh_token") ||
        !raw.code_challenge_methods_supported?.includes("S256")
      )
        throw new Error("Invalid MCP OAuth metadata")
      const metadata: OAuthMetadata = {
        issuer: raw.issuer,
        authorization_endpoint: raw.authorization_endpoint,
        token_endpoint: raw.token_endpoint,
        scopes_supported: config.oauth.scopes,
        response_types_supported: ["code"],
        response_modes_supported: ["query"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
        code_challenge_methods_supported: ["S256"],
        authorization_response_iss_parameter_supported: true,
        client_id_metadata_document_supported: false,
      }
      // Fail startup for a misconfigured server verifier; the random probe cannot be a real access token.
      if (
        (await security.verifyAccessToken(randomUUID(), config.verifier)) !==
        null
      )
        throw new Error("Invalid MCP verifier probe")
      return new McpHttpBoundary(
        config,
        security,
        expensePage
          ? new McpToolRegistry(
              [
                ...registry.tools,
                ...security.expenseTools(
                  expensePage,
                  config.oauth.scopes.includes(
                    MCP_EXPENSE_RECORD_TOOL_POLICY.scope
                  )
                ),
              ],
              config.oauth.scopes
            )
          : registry,
        metadata
      )
    } catch {
      await security.close()
      throw new Error("MCP boundary initialization unavailable")
    }
  }
  private endpoint(path: string): McpEndpoint | undefined {
    if (path === MCP_HTTP_PATH) return "mcp"
    const managementPath = new URL(this.#config.connectionsPage).pathname
    if (path === managementPath) return "connections-page"
    if (path === managementPath + "/login") return "connections-login"
    if (path === managementPath + "/disconnect") return "connections-disconnect"
    const purchasePath = this.#config.purchaseConfirmationPage
      ? new URL(this.#config.purchaseConfirmationPage).pathname
      : undefined
    if (purchasePath) {
      if (path === purchasePath) return "purchase-page"
      if (path === purchasePath + "/confirm") return "purchase-confirm"
      if (path === purchasePath + "/cancel") return "purchase-cancel"
    }
    const incomePath = this.#config.incomeConfirmationPage
      ? new URL(this.#config.incomeConfirmationPage).pathname
      : undefined
    if (incomePath) {
      if (path === incomePath) return "income-page"
      if (path === incomePath + "/confirm") return "income-confirm"
      if (path === incomePath + "/cancel") return "income-cancel"
    }
    const expensePath = this.#config.expenseConfirmationPage
      ? new URL(this.#config.expenseConfirmationPage).pathname
      : undefined
    if (expensePath) {
      if (path === expensePath) return "expense-page"
      if (path === expensePath + "/confirm") return "expense-confirm"
      if (path === expensePath + "/cancel") return "expense-cancel"
    }
    if (path === new URL(this.#config.oauth.loginPage).pathname)
      return "login-page"
    if (path === new URL(this.#config.oauth.consentPage).pathname)
      return "consent-page"
    if (
      path === new URL(this.#metadataUrl).pathname ||
      path === AS_ROOT ||
      path === AS_ROOT + this.#issuer.pathname
    )
      return "metadata"
    if (path === this.#issuer.pathname + "/oauth2/authorize") return "authorize"
    if (path === this.#issuer.pathname + "/gloria/login") return "login"
    if (path === this.#issuer.pathname + "/oauth2/consent") return "consent"
    if (path === this.#issuer.pathname + "/oauth2/token") return "token"
    if (
      path === this.#issuer.pathname ||
      path.startsWith(this.#issuer.pathname + "/") ||
      (incomePath && path.startsWith(incomePath + "/")) ||
      (expensePath && path.startsWith(expensePath + "/")) ||
      (purchasePath && path.startsWith(purchasePath + "/"))
    )
      return "blocked"
  }
  private challenge(error: OAuthError, scope?: string) {
    return bearerAuthChallengeResponse(error, {
      resourceMetadataUrl: this.#metadataUrl,
      ...(scope && { requiredScopes: [scope] }),
    })
  }
  private agendaScopeChallenge(): CallToolResult {
    const message = "Additional agenda permission required"
    return {
      isError: true,
      content: [{ type: "text", text: message }],
      _meta: {
        "mcp/www_authenticate": [
          `Bearer error="insufficient_scope", error_description="${message}", scope="${MCP_AGENDA_CREATE_POLICY.scope}", resource_metadata="${this.#metadataUrl}"`,
        ],
      },
    }
  }
  private async reauthorize(auth: AuthInfo, requirement: McpToolRequirement) {
    const prior = this.#authorized.get(auth)?.token
    if (!prior || !this.#rate.take("mcp", "grant", prior.grantId))
      throw new McpToolDenied()
    const token = await this.#security.verifyAccessToken(
      auth.token,
      this.#config.verifier
    )
    if (
      !token ||
      token.grantId !== prior.grantId ||
      token.userId !== prior.userId ||
      token.churchId !== prior.churchId ||
      token.clientId !== prior.clientId ||
      token.resource !== prior.resource ||
      !sameScopes(token.scopes, prior.scopes)
    )
      throw new McpToolDenied()
    try {
      const identity = await this.#security.authorizeTool(token, requirement)
      if (token.expiresAt <= Date.now() / 1000) throw new McpToolDenied()
      return identity
    } catch (error) {
      if (error instanceof McpAuthorizationError) throw new McpToolDenied()
      throw error
    }
  }
  private async serveMcp(
    request: Request,
    parsedBody: unknown,
    mcpRequestId: string
  ): Promise<Response> {
    const header = request.headers.get("authorization")
    if (
      !header ||
      header.length > 4096 ||
      !/^Bearer [A-Za-z0-9._~+\/-]+=*$/i.test(header)
    )
      return this.challenge(invalidToken())
    let verified: VerifiedAccess | undefined
    let auth: AuthInfo
    try {
      auth = await verifyBearerToken(header, {
        expectedResource: this.#resource,
        resourceMetadataUrl: this.#metadataUrl,
        verifier: {
          verifyAccessToken: async (token) => {
            const value = await this.#security.verifyAccessToken(
              token,
              this.#config.verifier
            )
            if (!value) throw invalidToken()
            verified = value
            return {
              token,
              clientId: value.clientId,
              scopes: [...value.scopes],
              expiresAt: value.expiresAt,
              resource: new URL(value.resource),
            }
          },
        },
      })
    } catch (error) {
      if (
        error instanceof OAuthError &&
        error.code === OAuthErrorCode.InvalidToken
      )
        return this.challenge(invalidToken())
      return errorResponse(503, "temporarily_unavailable")
    }
    if (!verified) return this.challenge(invalidToken())
    if (!this.#rate.take("mcp", "grant", verified.grantId))
      return rateResponse()
    const { list, calls } = classifyTools(request, parsedBody)
    const candidates = list
      ? this.#registry.tools
      : this.#registry.tools.filter((tool) => calls.includes(tool.name))
    const allowed = new Set<string>(),
      stepUp = new Set<string>(),
      denied = new Map<string, Denial>()
    if (candidates.length) {
      try {
        const decisions = await this.#security.authorizeCatalog(
          verified,
          candidates.map((tool) => tool.requirement),
          verified.hostScopes.includes(MCP_AGENDA_CREATE_POLICY.scope) &&
            this.#config.oauth.scopes.includes(MCP_AGENDA_CREATE_POLICY.scope)
            ? [MCP_AGENDA_CREATE_POLICY.scope]
            : []
        )
        for (const [index, tool] of candidates.entries()) {
          const decision = decisions[index]
          if (decision === "allowed") allowed.add(tool.name)
          else if (decision === "step_up") stepUp.add(tool.name)
          else if (decision === "scope" || decision === "permission")
            denied.set(tool.name, decision)
          else return errorResponse(503, "temporarily_unavailable")
        }
      } catch (error) {
        if (error instanceof McpAuthorizationError)
          return this.challenge(invalidToken())
        return errorResponse(503, "temporarily_unavailable")
      }
    }
    for (const name of calls) {
      const denial = denied.get(name)
      const lockedBatch = stepUp.has(name) && Array.isArray(parsedBody)
      if (denial || lockedBatch)
        mcpHttpAudit.tool({ mcpRequestId, tool: name, outcome: "denied" })
      if (denial === "scope" || lockedBatch)
        return this.challenge(
          new OAuthError(
            OAuthErrorCode.InsufficientScope,
            "Insufficient scope"
          ),
          this.#registry.tools.find((tool) => tool.name === name)!.requirement
            .scope
        )
      if (denial === "permission") return errorResponse(403, "access_denied")
    }
    if (verified.expiresAt <= Date.now() / 1000)
      return this.challenge(invalidToken())
    this.#authorized.set(auth, {
      allowed,
      stepUp,
      token: verified,
      mcpRequestId,
    })
    return this.#transport.fetch(
      request,
      async () => errorResponse(404, "not_found"),
      { authInfo: auth, parsedBody }
    )
  }
  private async dispatch(
    request: Request,
    endpoint: McpEndpoint,
    mcpRequestId: string
  ): Promise<Response> {
    if (endpoint === "blocked") return errorResponse(404, "not_found")
    if (endpoint === "purchase-page") {
      const language = request.headers.get("accept-language")
      const params = new URL(request.url).searchParams
      const operationId = incomeOperationId.safeParse(params.get("operationId"))
      if (params.size !== 1 || !operationId.success)
        return interactionErrorPage(language, 400)
      try {
        const preview = await this.#security.previewPurchase(
          request.headers,
          operationId.data
        )
        return purchaseConfirmationPage(
          preview,
          language,
          new URL(this.#config.purchaseConfirmationPage!).pathname,
          new URL(this.#config.connectionsPage).pathname + "/login",
          operationId.data
        )
      } catch (error) {
        return interactionErrorPage(
          language,
          error instanceof McpAuthorizationError ||
            (error instanceof McpPurchaseOperationError &&
              error.name === "MCP_PURCHASE_NOT_FOUND")
            ? 404
            : 503
        )
      }
    }
    if (endpoint === "income-page") {
      const language = request.headers.get("accept-language")
      const params = new URL(request.url).searchParams
      const operationId = incomeOperationId.safeParse(params.get("operationId"))
      if (params.size !== 1 || !operationId.success)
        return interactionErrorPage(language, 400)
      try {
        const preview = await this.#security.previewIncome(
          request.headers,
          operationId.data
        )
        return incomeConfirmationPage(
          preview,
          language,
          new URL(this.#config.incomeConfirmationPage!).pathname,
          new URL(this.#config.connectionsPage).pathname + "/login",
          operationId.data
        )
      } catch (error) {
        return interactionErrorPage(
          language,
          error instanceof McpAuthorizationError ||
            (error instanceof McpIncomeOperationError &&
              error.name === "MCP_INCOME_NOT_FOUND")
            ? 404
            : 503
        )
      }
    }
    if (endpoint === "expense-page") {
      const language = request.headers.get("accept-language")
      const params = new URL(request.url).searchParams
      const operationId = incomeOperationId.safeParse(params.get("operationId"))
      if (params.size !== 1 || !operationId.success)
        return interactionErrorPage(language, 400)
      try {
        const preview = await this.#security.previewExpense(
          request.headers,
          operationId.data
        )
        return expenseConfirmationPage(
          preview,
          language,
          new URL(this.#config.expenseConfirmationPage!).pathname,
          new URL(this.#config.connectionsPage).pathname + "/login",
          operationId.data
        )
      } catch (error) {
        return interactionErrorPage(
          language,
          error instanceof McpAuthorizationError ||
            (error instanceof McpExpenseOperationError &&
              error.name === "MCP_EXPENSE_NOT_FOUND")
            ? 404
            : 503
        )
      }
    }
    if (endpoint === "connections-page") {
      const language = request.headers.get("accept-language")
      const params = new URL(request.url).searchParams
      const after = params.get("after")
      if (
        [...params.keys()].some((key) => key !== "after") ||
        params.getAll("after").length > 1 ||
        (after !== null && !isMcpGrantId(after))
      )
        return interactionErrorPage(language, 400)
      try {
        const preview = await this.#security.connections(request.headers, after)
        return connectionsPage(
          preview,
          language,
          new URL(this.#config.connectionsPage).pathname,
          after
        )
      } catch {
        return interactionErrorPage(language, 503)
      }
    }
    if (endpoint === "login-page" || endpoint === "consent-page") {
      const language = request.headers.get("accept-language")
      try {
        const preview = await this.#security.preview(
          endpoint === "login-page" ? "login" : "consent",
          new URL(request.url).search.slice(1),
          request.headers
        )
        return interactionPage(
          preview,
          language,
          this.#issuer.pathname,
          new URL(this.#config.oauth.consentPage).pathname
        )
      } catch (error) {
        const status =
          error instanceof APIError &&
          error.statusCode >= 400 &&
          error.statusCode < 500
            ? error.statusCode
            : error instanceof McpAuthorizationError
              ? 400
              : 503
        return interactionErrorPage(language, status)
      }
    }

    if (endpoint === "metadata") {
      const data =
        new URL(request.url).pathname === new URL(this.#metadataUrl).pathname
          ? this.#prm
          : this.#metadata
      return request.method === "HEAD"
        ? new Response(null, {
            headers: { "Content-Type": "application/json" },
          })
        : Response.json(data)
    }
    if (endpoint === "purchase-confirm") return this.confirmPurchase(request)
    let body: string | undefined, parsedBody: unknown
    if (request.method === "POST") {
      const contentType = request.headers.get("content-type")
      if (
        endpoint === "token"
          ? contentType?.split(";")[0]?.trim().toLowerCase() !==
            "application/x-www-form-urlencoded"
          : !isJsonContentType(contentType)
      )
        throw new McpHttpInputError(415, "unsupported_media_type")
      if (
        request.headers.has("content-encoding") &&
        request.headers.get("content-encoding") !== "identity"
      )
        throw new McpHttpInputError(415, "unsupported_media_type")
      body = await readMcpBody(
        request,
        endpoint === "mcp" ? MCP_BODY_BYTES : OAUTH_BODY_BYTES
      )
      if (endpoint === "mcp") {
        try {
          parsedBody = JSON.parse(body)
        } catch {
          throw new McpHttpInputError(400, "invalid_request")
        }
      }
    }
    const normalized = canonicalRequest(request, new URL(request.url), body)
    if (endpoint === "mcp")
      return this.serveMcp(normalized, parsedBody, mcpRequestId)
    if (
      endpoint === "connections-login" ||
      endpoint === "connections-disconnect"
    )
      return this.manageConnection(normalized, endpoint)
    if (endpoint === "income-confirm" || endpoint === "income-cancel")
      return this.manageIncome(normalized, endpoint)
    if (endpoint === "expense-confirm" || endpoint === "expense-cancel")
      return this.manageExpense(normalized, endpoint)
    if (endpoint === "purchase-cancel") {
      try {
        const body = await readJson(normalized, incomeCancelBody)
        const result = await this.#security.cancelPurchase(
          normalized.headers,
          body.operationId
        )
        return result
          ? Response.json(result)
          : errorResponse(401, "invalid_session")
      } catch (error) {
        return this.purchaseError(error)
      }
    }
    return this.#security.handle(normalized)
  }
  private async confirmPurchase(request: Request): Promise<Response> {
    try {
      if (
        request.headers.has("content-encoding") &&
        request.headers.get("content-encoding") !== "identity"
      )
        return errorResponse(415, "unsupported_media_type")
      if (isJsonContentType(request.headers.get("content-type"))) {
        const normalized = canonicalRequest(
          request,
          new URL(request.url),
          await readMcpBody(request, OAUTH_BODY_BYTES)
        )
        const body = await readJson(normalized, incomeConfirmBody)
        const result = await this.#security.confirmPurchase(
          normalized.headers,
          body.operationId
        )
        return result
          ? Response.json(result)
          : errorResponse(401, "invalid_session")
      }
      const contentType = request.headers.get("content-type") ?? ""
      if (!contentType.toLowerCase().startsWith("multipart/form-data;"))
        return errorResponse(415, "unsupported_media_type")
      // Match the existing purchase UI's 10 MiB limit and the ERP upload caps.
      const maxFileBytes = Math.min(
        10 * 1024 * 1024,
        Number(process.env.UPLOAD_MAX_FILE_BYTES ?? 25 * 1024 * 1024)
      )
      const maxBodyBytes = Number(
        process.env.UPLOAD_MAX_BODY_BYTES ?? 25 * 1024 * 1024
      )
      if (
        !Number.isSafeInteger(maxFileBytes) ||
        maxFileBytes <= 0 ||
        !Number.isSafeInteger(maxBodyBytes) ||
        maxBodyBytes <= 0
      )
        throw new Error("Invalid ERP upload configuration")
      const bytes = await readMcpBody(
        request,
        Math.min(maxBodyBytes, maxFileBytes + 16 * 1024),
        true
      )
      let form: Awaited<ReturnType<Response["formData"]>>
      try {
        form = await new Response(new Uint8Array(bytes), {
          headers: { "Content-Type": contentType },
        }).formData()
      } catch {
        return errorResponse(400, "invalid_request")
      }
      const operationId = incomeOperationId.safeParse(form.get("operationId"))
      const invoice = form.get("file")
      if (
        [...form.keys()].length !== 2 ||
        !operationId.success ||
        !(invoice instanceof File) ||
        !invoice.size
      )
        return errorResponse(400, "invalid_request")
      if (invoice.size > maxFileBytes)
        return errorResponse(413, "payload_too_large")
      // Same formats as FormPurchaseCash; the ERP uploader already accepts PDF/image MIME types.
      const header = Buffer.from(await invoice.arrayBuffer()).subarray(0, 12)
      const allowed = matchesMcpReceiptMedia(invoice.type, header)
      if (!allowed || !/\.(pdf|jpe?g|png|webp)$/i.test(invoice.name))
        return errorResponse(415, "unsupported_media_type")
      const result = await this.#security.confirmPurchase(
        request.headers,
        operationId.data,
        invoice
      )
      return result
        ? Response.json(result)
        : errorResponse(401, "invalid_session")
    } catch (error) {
      if (error instanceof McpHttpInputError) throw error
      return this.purchaseError(error)
    }
  }
  private purchaseError(error: unknown): Response {
    if (error instanceof APIError && error.statusCode === 400)
      return errorResponse(400, "invalid_request")
    if (error instanceof McpAuthorizationError)
      return errorResponse(403, "authorization_denied")
    if (error instanceof McpPurchaseOperationError) {
      if (error.name === "MCP_PURCHASE_NOT_FOUND")
        return errorResponse(404, "not_found")
      if (error.name === "MCP_PURCHASE_OUTCOME_UNKNOWN")
        return errorResponse(503, "outcome_unknown")
    }
    if (error instanceof DomainException)
      return errorResponse(409, "operation_rejected")
    return errorResponse(503, "outcome_unknown")
  }
  private async manageIncome(
    request: Request,
    endpoint: "income-confirm" | "income-cancel"
  ): Promise<Response> {
    try {
      const body =
        endpoint === "income-confirm"
          ? await readJson(request, incomeConfirmBody)
          : await readJson(request, incomeCancelBody)
      const result =
        endpoint === "income-confirm"
          ? await this.#security.confirmIncome(
              request.headers,
              body.operationId
            )
          : await this.#security.cancelIncome(request.headers, body.operationId)
      return result
        ? Response.json(result)
        : errorResponse(401, "invalid_session")
    } catch (error) {
      if (error instanceof APIError && error.statusCode === 400)
        return errorResponse(400, "invalid_request")
      if (error instanceof McpAuthorizationError)
        return errorResponse(403, "authorization_denied")
      if (error instanceof McpIncomeOperationError) {
        if (error.name === "MCP_INCOME_NOT_FOUND")
          return errorResponse(404, "not_found")
        if (error.name === "MCP_INCOME_OUTCOME_UNKNOWN")
          return errorResponse(503, "outcome_unknown")
      }
      if (error instanceof DomainException)
        return errorResponse(409, "operation_rejected")
      return errorResponse(503, "outcome_unknown")
    }
  }
  private async manageExpense(
    request: Request,
    endpoint: "expense-confirm" | "expense-cancel"
  ): Promise<Response> {
    try {
      const body =
        endpoint === "expense-confirm"
          ? await readJson(request, incomeConfirmBody)
          : await readJson(request, incomeCancelBody)
      const result =
        endpoint === "expense-confirm"
          ? await this.#security.confirmExpense(
              request.headers,
              body.operationId
            )
          : await this.#security.cancelExpense(
              request.headers,
              body.operationId
            )
      return result
        ? Response.json(result)
        : errorResponse(401, "invalid_session")
    } catch (error) {
      if (error instanceof APIError && error.statusCode === 400)
        return errorResponse(400, "invalid_request")
      if (error instanceof McpAuthorizationError)
        return errorResponse(403, "authorization_denied")
      if (error instanceof McpExpenseOperationError) {
        if (error.name === "MCP_EXPENSE_NOT_FOUND")
          return errorResponse(404, "not_found")
        if (error.name === "MCP_EXPENSE_OUTCOME_UNKNOWN")
          return errorResponse(503, "outcome_unknown")
      }
      if (error instanceof DomainException)
        return errorResponse(409, "operation_rejected")
      return errorResponse(503, "outcome_unknown")
    }
  }
  private async manageConnection(
    request: Request,
    endpoint: "connections-login" | "connections-disconnect"
  ): Promise<Response> {
    try {
      if (endpoint === "connections-disconnect") {
        const body = await readJson(request, disconnectBody)
        await this.#security.disconnect(request.headers, body.grantId)
        return new Response(null, { status: 204 })
      }
      const body = await readJson(request, operatorLoginBody)
      const response = await this.#security.login(body)
      if (response.status === 401)
        return errorResponse(401, "invalid_credentials")
      if (response.status !== 200)
        return errorResponse(
          response.status >= 500 ? 503 : 400,
          response.status >= 500 ? "temporarily_unavailable" : "invalid_request"
        )
      // Only a secure SDK session cookie; never the raw provider body or redirects.
      const cookies = response.headers.getSetCookie()
      const cookie = cookies[0]
      const attrs =
        cookie
          ?.split(";")
          .slice(1)
          .map((value) => value.trim().toLowerCase()) ?? []
      if (
        cookies.length !== 1 ||
        !cookie ||
        !cookie.startsWith("__Secure-") ||
        !attrs.includes("secure") ||
        !attrs.includes("httponly") ||
        !attrs.includes("samesite=lax") ||
        !attrs.includes("path=/") ||
        attrs.some((value) => value.startsWith("domain="))
      )
        throw new Error("Invalid SDK session cookie")
      return new Response(null, {
        status: 204,
        headers: { "Set-Cookie": cookie },
      })
    } catch (error) {
      if (error instanceof APIError && error.statusCode === 401)
        return errorResponse(
          401,
          endpoint === "connections-login"
            ? "invalid_credentials"
            : "invalid_session"
        )
      if (error instanceof APIError && error.statusCode === 400)
        return errorResponse(400, "invalid_request")
      if (
        error instanceof McpAuthorizationError &&
        error.name === "MCP_INVALID_GRANT"
      )
        return errorResponse(404, "not_found")
      return errorResponse(503, "temporarily_unavailable")
    }
  }
  async fetch<T extends Response | undefined>(
    request: Request,
    server: unknown,
    next: () => T | Promise<T>
  ): Promise<Response | T> {
    const url = new URL(request.url),
      endpoint = this.endpoint(url.pathname)
    if (!endpoint) return next()
    const start = Date.now(),
      mcpRequestId = randomUUID()
    let origin: string | null = null,
      response: Response
    try {
      const peer = peerAddress(server, request)
      const transport = transportProtocol(server)
      setIdleTimeout(server, request)
      const host = request.headers.get("host")
      if (
        !validateHostHeader(host, [this.#resource.hostname]).ok ||
        host !== this.#resource.host ||
        url.host !== this.#resource.host ||
        url.username ||
        url.password ||
        url.hash
      )
        response = errorResponse(400, "invalid_host")
      else if (
        !(transport === "https:" && url.protocol === "https:") &&
        !(
          transport === "http:" &&
          url.protocol === "http:" &&
          (peer === "127.0.0.1" ||
            peer === "::1" ||
            peer === "::ffff:127.0.0.1") &&
          request.headers.get("x-forwarded-proto") === "https"
        )
      )
        response = errorResponse(400, "https_required")
      else if (this.#closed)
        response = errorResponse(503, "temporarily_unavailable")
      else if (
        !this.#rate.take(endpoint, "global") ||
        !this.#rate.take(endpoint, "peer", peer ?? "unknown")
      )
        response = rateResponse()
      else if (
        request.url.length > 8192 ||
        [...request.headers].reduce(
          (sum, [key, value]) => sum + key.length + value.length,
          0
        ) > 16384
      )
        response = errorResponse(413, "payload_too_large")
      else {
        const page = interactionEndpoint(endpoint)
        const ui = interactionMutation(endpoint)
        try {
          origin = allowedOrigin(
            request,
            ui || page ? [this.#issuer.origin] : this.#origins
          )
        } catch {
          if (request.body && !request.bodyUsed)
            void request.body.cancel().catch(() => {})
          return this.finish(
            endpoint,
            errorResponse(403, "invalid_origin"),
            null,
            start,
            mcpRequestId
          )
        }
        if (
          request.method !== "POST" &&
          (request.body ||
            request.headers.has("transfer-encoding") ||
            (request.headers.has("content-length") &&
              request.headers.get("content-length") !== "0"))
        ) {
          if (request.body && !request.bodyUsed)
            void request.body.cancel().catch(() => {})
          return this.finish(
            endpoint,
            errorResponse(400, "invalid_request"),
            origin,
            start,
            mcpRequestId
          )
        }
        if (request.method === "OPTIONS") {
          const result = preflight(request, endpoint, origin)
          mcpHttpAudit.request({
            endpoint,
            mcpRequestId,
            status: result.status,
            durationMs: Date.now() - start,
          })
          return result
        }
        if (endpoint === "blocked") response = errorResponse(404, "not_found")
        else if (!ALLOWED_METHODS[endpoint].includes(request.method))
          response = errorResponse(405, "method_not_allowed", {
            Allow: ALLOWED_METHODS[endpoint].join(", "),
          })
        else if (ui && origin !== this.#issuer.origin)
          response = errorResponse(403, "invalid_origin")
        else if (endpoint === "token" && request.headers.has("cookie"))
          response = errorResponse(400, "invalid_request")
        else if (endpoint !== "authorize" && !page && url.search)
          response = errorResponse(400, "invalid_request")
        else {
          url.protocol = "https:"
          const canonical = new Request(url.href, request)
          response = await this.dispatch(canonical, endpoint, mcpRequestId)
        }
      }
    } catch (error) {
      response =
        error instanceof McpHttpInputError
          ? errorResponse(error.status, error.code)
          : errorResponse(503, "temporarily_unavailable")
    }
    if (response.status >= 400 && request.body && !request.bodyUsed)
      void request.body.cancel().catch(() => {})
    return this.finish(endpoint, response, origin, start, mcpRequestId)
  }
  private finish(
    endpoint: McpEndpoint,
    response: Response,
    origin: string | null,
    start: number,
    mcpRequestId: string
  ): Response {
    mcpHttpAudit.request({
      endpoint,
      mcpRequestId,
      status: response.status,
      durationMs: Date.now() - start,
    })
    return decorate(response, origin, interactionEndpoint(endpoint))
  }
  async close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    this.#rate.close()
    try {
      await this.#transport.close()
    } finally {
      await this.#security.close()
    }
  }
}
