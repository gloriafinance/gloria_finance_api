import { randomUUID } from "node:crypto"
import { AsyncLocalStorage } from "node:async_hooks"
import { oauthProvider, type OAuthOptions } from "@better-auth/oauth-provider"
import { betterAuth } from "better-auth"
import { APIError } from "better-auth/api"
import type {
  AuthenticateMcpUser,
  McpLoginRequest,
} from "../../applications/mcp/AuthenticateMcpUser"
import type { FindChurchById } from "@/Church/applications/church/FindChurchById"
import { ChurchStatus } from "@/Church/domain/enums/ChurchStatus.enum"
import type { ListMcpConnections } from "../../applications/mcp/ListMcpConnections"
import type { ResolveMcpIdentity } from "../../applications/mcp/ResolveMcpIdentity"
import { McpOAuthStorage } from "./McpOAuthStorage"
import type { McpMongoTopology } from "../persistence/McpMongoPolicy"
import {
  mcpOAuthConfigSchema,
  mcpClientRegistrationSchema,
  mcpClientScopeUpdateSchema,
  type McpClientScopeUpdate,
  type McpUpdatedClientScopes,
  isMcpRedirectUri,
  type McpOAuthConfig,
  type McpClientRegistration,
  type McpRegisteredClient,
} from "./McpOAuthConfig"
import { gloriaLoginPlugin } from "./GloriaLoginPlugin"
import { McpAuthorizationError } from "../../domain/exceptions/McpAuthorizationError"
import { McpAuthorizationLifecycle } from "../../applications/mcp/McpAuthorizationLifecycle"
import type { VerifiedMcpToken } from "../../applications/mcp/AuthorizeMcpTool"
import {
  sameScopes,
  MCP_ATTEMPT_TTL_SECONDS,
} from "../../domain/McpAuthorizationAttempt"
import type {
  McpAttemptBinding,
  McpAuthorizationRequest,
} from "../../domain/McpAuthorizationAttempt"
import { mcpGrantHooks, type McpTokenFlow } from "./McpOAuthGrantHooks"
import {
  ATTEMPT_PARAMETER,
  signedAuthorization,
  initialAuthorization,
  readJson,
  loginBody,
  operatorLoginBody,
  consentBody,
  parseScopes,
  readTokenRequest,
  oauthError,
} from "./McpOAuthRequest"

import { interactionRedirect, callbackRedirect } from "./McpOAuthResponse"

type Dependencies = {
  authentication: AuthenticateMcpUser
  identity: ResolveMcpIdentity
  lifecycle: McpAuthorizationLifecycle
  findChurch: FindChurchById
  listConnections: ListMcpConnections
}

export type McpInteractionPreview =
  | { kind: "login"; clientName: string }
  | {
      kind: "consent"
      clientName: string
      churchName: string
      scopes: string[]
    }

export type McpConnectionsPreview =
  | { kind: "login" }
  | {
      kind: "connections"
      identityActive: boolean
      connections: {
        grantId: string
        clientName: string | null
        available: boolean
        grantedAt: string
        currentChurch: boolean
        scopes: string[]
      }[]
      nextCursor: string | null
    }

function validDisplayName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    !!value &&
    value.trim() === value &&
    value.length <= 150
  )
}

function displayName(value: unknown): string {
  // Bound the display contract; no coercion or truncation.
  if (!validDisplayName(value)) throw oauthError("invalid_request")
  return value
}

function createProvider(
  config: McpOAuthConfig,
  dependencies: Dependencies,
  storage: McpOAuthStorage,
  tokenFlow: AsyncLocalStorage<McpTokenFlow>
) {
  const issuer = new URL(config.issuer)
  async function isOperator(userId: string | undefined): Promise<boolean> {
    if (!userId || !config.operatorUserIds.includes(userId)) return false
    try {
      await dependencies.identity.execute(userId)
      return true
    } catch (error) {
      if (
        error instanceof McpAuthorizationError &&
        error.name === "MCP_IDENTITY_NOT_ALLOWED"
      )
        return false
      throw error
    }
  }

  const hooks = mcpGrantHooks(
    dependencies.lifecycle,
    config.resource,
    config.consentPage,
    config.issuer,
    tokenFlow
  )
  const providerOptions: OAuthOptions<string[]> = {
    disableJwtPlugin: true,
    scopes: config.scopes,
    grantTypes: ["authorization_code", "refresh_token"],
    resourceSeedMode: "merge",
    resources: [
      {
        identifier: config.resource,
        allowedScopes: config.scopes,
      },
    ],
    enforcePerClientResources: true,
    allowDynamicClientRegistration: false,
    allowUnauthenticatedClientRegistration: false,
    clientRegistrationRequirePKCE: true,
    advertisedMetadata: {
      token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
    },
    loginPage: config.loginPage,
    consentPage: config.consentPage,
    storeTokens: "hashed",
    refreshTokenReuseInterval: 0,
    signedQueryExpiresIn: MCP_ATTEMPT_TTL_SECONDS,
    codeExpiresIn: MCP_ATTEMPT_TTL_SECONDS,
    ...hooks.options,
    clientReference: () => "gloria-mcp",
    clientPrivileges: async ({ action, user }) =>
      (action === "create" || action === "update") &&
      (await isOperator(user?.id)),
    resourcePrivileges: async ({ action, user, resourceId }) =>
      action === "link" &&
      resourceId === config.resource &&
      (await isOperator(user?.id)),
  }
  return betterAuth({
    database: storage.adapter(),
    baseURL: issuer.origin,
    basePath: issuer.pathname,
    secret: config.secret,
    trustedOrigins: [
      issuer.origin,
      new URL(config.loginPage).origin,
      new URL(config.consentPage).origin,
    ],
    emailAndPassword: { enabled: false },
    advanced: {
      // Custom ID generator prevents Mongo ObjectId coercion of Gloria URNs.
      database: { generateId: () => randomUUID() },
      cookiePrefix: "gloria_mcp",
      useSecureCookies: true,
    },
    session: { cookieCache: { enabled: false } },
    // No raw SDK diagnostics containing credentials; the future HTTP boundary
    // owns sanitized operational logging.
    logger: { disabled: true },
    plugins: [
      oauthProvider(providerOptions),
      hooks.plugin(providerOptions),
      gloriaLoginPlugin(dependencies.authentication),
    ],
  })
}

/**
 * Internal AS adapter, exact route allowlist. Never mount the SDK handler
 * directly. DEV-02.3 owns the production HTTP security boundary.
 */
export class McpOAuthProvider {
  #auth: ReturnType<typeof createProvider>
  #storage: McpOAuthStorage
  #config: McpOAuthConfig
  #lifecycle: McpAuthorizationLifecycle
  #tokenFlow: AsyncLocalStorage<McpTokenFlow>
  #findChurch: FindChurchById
  #listConnections: ListMcpConnections

  private constructor(
    auth: ReturnType<typeof createProvider>,
    storage: McpOAuthStorage,
    config: McpOAuthConfig,
    lifecycle: McpAuthorizationLifecycle,
    tokenFlow: AsyncLocalStorage<McpTokenFlow>,
    findChurch: FindChurchById,
    listConnections: ListMcpConnections
  ) {
    this.#auth = auth
    this.#storage = storage
    this.#config = config
    this.#lifecycle = lifecycle
    this.#tokenFlow = tokenFlow
    this.#findChurch = findChurch
    this.#listConnections = listConnections
  }

  static async open(
    input: McpOAuthConfig,
    dependencies: Dependencies,
    expectedTopology: McpMongoTopology
  ): Promise<McpOAuthProvider> {
    const parsed = mcpOAuthConfigSchema.safeParse(input)
    if (!parsed.success) throw new Error("Invalid MCP OAuth configuration")
    const config = parsed.data
    const storage = await McpOAuthStorage.open(
      config.mongoUri,
      expectedTopology
    )
    try {
      const tokenFlow = new AsyncLocalStorage<McpTokenFlow>()
      const auth = createProvider(config, dependencies, storage, tokenFlow)
      const context = await auth.$context
      // The provider's startup resource seed can log and continue on failure.
      // Verify that the exact intended resource policy is really persisted.
      const resource = await context.adapter.findOne<{
        identifier: string
        disabled: boolean
        allowedScopes: string[]
      }>({
        model: "oauthResource",
        where: [{ field: "identifier", value: config.resource }],
      })
      if (
        !resource ||
        resource.identifier !== config.resource ||
        resource.disabled !== false ||
        !Array.isArray(resource.allowedScopes) ||
        resource.allowedScopes.length !== config.scopes.length ||
        !config.scopes.every((scope) => resource.allowedScopes.includes(scope))
      ) {
        throw new Error("MCP OAuth resource initialization failed")
      }
      return new McpOAuthProvider(
        auth,
        storage,
        config,
        dependencies.lifecycle,
        tokenFlow,
        dependencies.findChurch,
        dependencies.listConnections
      )
    } catch {
      await storage.close()
      throw new Error("MCP OAuth provider initialization failed")
    }
  }

  async login(request: McpLoginRequest): Promise<Response> {
    const parsed = operatorLoginBody.safeParse(request)
    if (!parsed.success) throw oauthError("invalid_request")
    return this.#auth.api.gloriaLogin({ body: parsed.data, asResponse: true })
  }

  async metadata() {
    return this.#auth.api.getOAuthServerConfig()
  }

  async preregister(
    sessionHeaders: Headers,
    input: McpClientRegistration
  ): Promise<McpRegisteredClient> {
    const parsed = mcpClientRegistrationSchema.safeParse(input)
    if (!parsed.success)
      throw new Error("Invalid MCP OAuth client registration")
    const request = parsed.data
    if (
      request.kind === "host" &&
      !request.scopes.every((scope) => this.#config.scopes.includes(scope))
    ) {
      throw new Error("Invalid MCP OAuth client scopes")
    }

    const isHost = request.kind === "host"
    const authMethod = isHost ? request.authMethod : "client_secret_post"
    const result = await this.#auth.api
      .adminCreateOAuthClient({
        headers: sessionHeaders,
        body: {
          client_name: request.name,
          redirect_uris: isHost ? request.redirectUris : [request.redirectUri],
          application_type: isHost ? request.applicationType : "web",
          token_endpoint_auth_method: authMethod,
          scope: (isHost ? request.scopes : this.#config.scopes).join(" "),
          grant_types: isHost
            ? ["authorization_code", "refresh_token"]
            : ["authorization_code"],
          response_types: ["code"],
          resources: [this.#config.resource],
          require_pkce: true,
          skip_consent: false,
          subject_type: "public",
          metadata: { gloria_client_kind: request.kind },
        },
      })
      .catch((error: unknown) => {
        if (error instanceof APIError && error.statusCode < 500) {
          throw new APIError(error.status, {
            message: "MCP OAuth client registration rejected",
          })
        }
        throw new APIError("SERVICE_UNAVAILABLE", {
          message: "MCP OAuth registration unavailable",
        })
      })

    if (!result.client_id) {
      throw new Error("MCP OAuth client registration failed")
    }
    if (authMethod === "none" && isHost) {
      if (result.client_secret)
        throw new Error("MCP OAuth public client registration failed")
      return { kind: "host", clientId: result.client_id, authMethod }
    }
    if (!result.client_secret) {
      throw new Error("MCP OAuth confidential client registration failed")
    }
    return {
      kind: request.kind,
      clientId: result.client_id,
      authMethod: "client_secret_post",
      clientSecret: result.client_secret,
    }
  }

  async extendHostScopes(
    sessionHeaders: Headers,
    input: McpClientScopeUpdate
  ): Promise<McpUpdatedClientScopes> {
    const parsed = mcpClientScopeUpdateSchema.safeParse(input)
    if (!parsed.success) throw new Error("Invalid MCP OAuth scope update")
    const { clientId, addScopes } = parsed.data
    // Only the private server method can update a host. The existing check
    // excludes the verifier, disabled and unowned clients, and requires PKCE.
    const client = await this.client(clientId, "host")
    if (!client.scopes?.length)
      throw new Error("Invalid MCP OAuth client scopes")
    const scopes = [...new Set([...client.scopes, ...addScopes])]
    if (!scopes.every((scope) => this.#config.scopes.includes(scope)))
      throw new Error("Invalid MCP OAuth client scopes")

    // Better Auth's server-only API enforces the fresh operator privileges
    // and client ownership. Updating only scope preserves the client secret,
    // redirects, grant types, auth method and the existing resource link.
    const result = await this.#auth.api.adminUpdateOAuthClient({
      headers: sessionHeaders,
      body: { client_id: clientId, update: { scope: scopes.join(" ") } },
    })
    if (
      result.client_id !== clientId ||
      !result.scope ||
      !sameScopes(parseScopes(result.scope), scopes)
    )
      throw new Error("MCP OAuth client scope update unavailable")
    return { kind: "host-scope-update", clientId, scopes }
  }

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const issuer = new URL(this.#config.issuer)
    if (
      url.origin !== issuer.origin ||
      !url.pathname.startsWith(issuer.pathname + "/")
    ) {
      return new Response(null, { status: 404 })
    }
    const path = url.pathname.slice(issuer.pathname.length)
    try {
      if (path === "/oauth2/authorize" && request.method === "GET")
        return await this.authorize(request, url)
      if (path === "/gloria/login" && request.method === "POST")
        return await this.oauthLogin(request)
      if (path === "/oauth2/consent" && request.method === "POST")
        return await this.consent(request)
      if (path === "/oauth2/token" && request.method === "POST")
        return await this.token(request)
      // No administrative, dynamic registration, generic session, continue,
      // consent mutation/deletion or raw introspection API.
      return new Response(null, { status: 404 })
    } catch (error) {
      if (error instanceof APIError) {
        return Response.json(
          { error: error.body?.error ?? "invalid_request" },
          {
            status: error.statusCode,
            headers: { "Cache-Control": "no-store" },
          }
        )
      }
      if (error instanceof McpAuthorizationError) {
        return Response.json(
          { error: "invalid_grant" },
          { status: 400, headers: { "Cache-Control": "no-store" } }
        )
      }
      return Response.json(
        { error: "temporarily_unavailable" },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      )
    }
  }

  private async client(clientId: string, kind: "host" | "resource-verifier") {
    const context = await this.#auth.$context
    const client = await context.adapter.findOne<{
      clientId: string
      name?: string
      disabled?: boolean
      referenceId?: string
      scopes?: string[]
      redirectUris: string[]
      requirePKCE?: boolean
      skipConsent?: boolean
      tokenEndpointAuthMethod?: string
      metadata?: unknown
    }>({
      model: "oauthClient",
      where: [{ field: "clientId", value: clientId }],
    })
    let metadata: unknown = client?.metadata
    if (typeof metadata === "string") {
      try {
        metadata = JSON.parse(metadata)
      } catch {
        throw oauthError("invalid_client")
      }
    }
    if (
      !client ||
      client.clientId !== clientId ||
      client.disabled ||
      client.referenceId !== "gloria-mcp" ||
      client.requirePKCE !== true ||
      client.skipConsent !== false ||
      typeof metadata !== "object" ||
      !metadata ||
      !("gloria_client_kind" in metadata) ||
      metadata.gloria_client_kind !== kind ||
      (kind === "resource-verifier"
        ? client.tokenEndpointAuthMethod !== "client_secret_post"
        : !["none", "client_secret_post"].includes(
            client.tokenEndpointAuthMethod ?? ""
          ))
    ) {
      throw oauthError("invalid_client")
    }
    return client
  }

  private async authorize(request: Request, url: URL): Promise<Response> {
    // RFC 8707 §2.1 permits a predefined default when the client omits resource.
    // This issuer serves exactly one configured MCP resource. Explicit values
    // still undergo strict validation, and the SDK enforces the client link.
    if (!url.searchParams.has("resource"))
      url.searchParams.set("resource", this.#config.resource)
    const parameters = initialAuthorization(
      url.searchParams,
      this.#config.resource
    )
    // A login hint is optional presentation data, never an authenticated
    // identity. Do not forward it or retain it in the signed interaction URL.
    url.searchParams.delete("login_hint")
    await this.hostRequest(parameters)
    const id = await this.#lifecycle.start(parameters)
    url.searchParams.set(ATTEMPT_PARAMETER, id)
    // Always obtain a new explicit provider consent for a new generation.
    url.searchParams.set(
      "prompt",
      url.searchParams.get("prompt")?.includes("login")
        ? "login consent"
        : "consent"
    )
    const response = await this.#auth.handler(
      new Request(url.toString(), {
        headers: request.headers,
        method: "GET",
        signal: request.signal,
      })
    )
    return this.noCode(response, id, parameters)
  }

  private async hostRequest(request: McpAuthorizationRequest) {
    const client = await this.client(request.clientId, "host")
    if (
      !isMcpRedirectUri(request.redirectUri) ||
      !client.redirectUris?.includes(request.redirectUri)
    )
      throw oauthError("invalid_request")
    if (
      !client.scopes ||
      !request.scopes.every(
        (scope) =>
          client.scopes!.includes(scope) && this.#config.scopes.includes(scope)
      )
    )
      throw oauthError("invalid_scope")
    return client
  }

  private async signedQuery(query: string) {
    const signed = await signedAuthorization(
      query,
      this.#config.secret,
      this.#config.resource
    )
    return { ...signed, client: await this.hostRequest(signed.request) }
  }

  /** Validate read-only page preview; do not bind, claim, refresh or cancel. */
  async preview(
    kind: "login" | "consent",
    query: string,
    headers: Headers
  ): Promise<McpInteractionPreview> {
    const signed = await this.signedQuery(query)
    const clientName = displayName(signed.client.name)
    if (kind === "login") {
      if (signed.sessionMarker !== null) throw oauthError("invalid_grant")
      await this.#lifecycle.pendingLogin(signed.id, signed.request)
      return { kind, clientName }
    }
    const session = await this.#auth.api.gloriaPreviewSession({ headers })
    if (!session || signed.sessionMarker !== session.sessionId)
      throw oauthError("invalid_grant", "UNAUTHORIZED")
    const reference = await this.#lifecycle.pendingConsent(
      signed.id,
      signed.request,
      session.userId,
      session.sessionId
    )
    const church = await this.#findChurch.execute(reference.churchId)
    if (
      church.getChurchId() !== reference.churchId ||
      church.getStatus() !== ChurchStatus.ACTIVE
    )
      throw oauthError("invalid_grant")
    return {
      kind,
      clientName,
      churchName: displayName(church.getName()),
      scopes: signed.request.scopes,
    }
  }

  /** Internal read-only signed session lookup; no OAuth token or cookie is returned. */
  async authenticatedUser(headers: Headers): Promise<string | null> {
    try {
      const session = await this.#auth.api.gloriaPreviewSession({ headers })
      return session?.userId ?? null
    } catch (error) {
      if (error instanceof APIError && error.statusCode === 401) return null
      throw error
    }
  }

  /** Standalone management preview; the signed session is read-only. */
  async connections(
    headers: Headers,
    after: string | null
  ): Promise<McpConnectionsPreview> {
    const userId = await this.authenticatedUser(headers)
    if (!userId) return { kind: "login" }
    const page = await this.#listConnections.execute(userId, after)
    const clientIds = [...new Set(page.grants.map((grant) => grant.clientId))]
    const context = await this.#auth.$context
    const rows = clientIds.length
      ? await context.adapter.findMany<{
          clientId: string
          name?: string
          disabled?: boolean
          referenceId?: string
          metadata?: unknown
        }>({
          model: "oauthClient",
          where: [{ field: "clientId", operator: "in", value: clientIds }],
          select: ["clientId", "name", "disabled", "referenceId", "metadata"],
          limit: clientIds.length + 1,
        })
      : []
    const apps = new Map<string, { name: string | null; available: boolean }>()
    for (const row of rows) {
      if (!clientIds.includes(row.clientId) || apps.has(row.clientId))
        throw new Error("Invalid persisted OAuth clients")
      let metadata = row.metadata
      if (typeof metadata === "string") {
        try {
          metadata = JSON.parse(metadata)
        } catch {
          metadata = null
        }
      }
      const host =
        row.referenceId === "gloria-mcp" &&
        typeof metadata === "object" &&
        metadata !== null &&
        "gloria_client_kind" in metadata &&
        metadata.gloria_client_kind === "host"
      const name = host && validDisplayName(row.name) ? row.name : null
      apps.set(row.clientId, {
        name,
        available: name !== null && row.disabled === false,
      })
    }
    return {
      kind: "connections",
      identityActive: page.identityActive,
      nextCursor: page.nextCursor,
      connections: page.grants.map(
        ({ grantId, clientId, grantedAt, currentChurch, scopes }) => {
          const app = apps.get(clientId)
          return {
            grantId,
            grantedAt,
            currentChurch,
            scopes,
            clientName: app?.name ?? null,
            available: app?.available ?? false,
          }
        }
      ),
    }
  }

  private async oauthLogin(request: Request): Promise<Response> {
    const body = await readJson(request, loginBody)
    const signed = await this.signedQuery(body.oauth_query)
    if (signed.sessionMarker !== null) throw oauthError("invalid_grant")
    await this.#lifecycle.pendingLogin(signed.id, signed.request)
    const response = await this.#auth.handler(request)
    return this.noCode(response, signed.id, signed.request)
  }

  private async noCode(
    response: Response,
    id: string,
    expected: McpAuthorizationRequest
  ): Promise<Response> {
    try {
      return await interactionRedirect(response, this.#config, id, expected)
    } catch (error) {
      await this.#lifecycle.cancel(id)
      throw error
    }
  }

  private async session(
    headers: Headers
  ): Promise<{ userId: string; sessionId: string }> {
    const authenticated = await this.#auth.api.getSession({ headers })
    if (!authenticated) throw oauthError("invalid_grant", "UNAUTHORIZED")
    return {
      userId: authenticated.user.id,
      sessionId: authenticated.session.id,
    }
  }

  private async consent(request: Request): Promise<Response> {
    const body = await readJson(request, consentBody)
    const signed = await this.signedQuery(body.oauth_query)
    const session = await this.session(request.headers)
    if (signed.sessionMarker !== session.sessionId)
      throw oauthError("invalid_grant", "UNAUTHORIZED")
    const scopes = parseScopes(body.scope)
    if (
      !scopes.every((scope) => signed.request.scopes.includes(scope)) ||
      (body.accept
        ? !scopes.some((scope) => scope !== "offline_access")
        : !sameScopes(scopes, signed.request.scopes))
    )
      throw oauthError("invalid_scope")
    let reference: McpAttemptBinding
    // Claim only after provider signature, client, session and exact binding.
    reference = await this.#lifecycle.claim(
      signed.id,
      signed.request,
      session.userId,
      session.sessionId,
      scopes
    )
    if (!body.accept) {
      await this.#lifecycle.cancel(signed.id)
      return callbackRedirect(
        await this.#auth.handler(request),
        signed.request,
        this.#config.issuer,
        false
      )
    }

    try {
      const response = await callbackRedirect(
        await this.#auth.handler(request),
        signed.request,
        this.#config.issuer,
        true
      )
      const context = await this.#auth.$context
      const consent = await context.adapter.findOne<{
        clientId: string
        userId: string
        referenceId: string
        scopes: string[]
        resources: string[]
      }>({
        model: "oauthConsent",
        where: [
          { field: "clientId", value: reference.clientId },
          { field: "userId", value: reference.userId },
          { field: "referenceId", value: reference.grantId },
        ],
      })
      if (
        !consent ||
        consent.referenceId !== reference.grantId ||
        consent.clientId !== reference.clientId ||
        consent.userId !== reference.userId ||
        !sameScopes(consent.scopes, scopes) ||
        consent.resources?.length !== 1 ||
        consent.resources[0] !== this.#config.resource
      ) {
        throw oauthError("invalid_grant")
      }
      // Provider has persisted consent and an undelivered code. Complete the
      // grant/attempt atomically before returning that code to the client.
      await this.#lifecycle.complete(signed.id, reference, scopes)
      await this.#lifecycle.requireActive(
        reference.grantId,
        reference.userId,
        reference.clientId,
        scopes
      )
      return response
    } catch (error) {
      // Never return a code on uncertain commit or retry. Revoke the same
      // generation even if the transaction committed before raising an error.
      try {
        await this.#lifecycle.discardWithheldCode(signed.id, reference)
      } catch {
        // No code is released and no claim is reopened. A later exact
        // disconnect/expired-attempt cleanup may resolve the durable state.
        throw new Error("MCP OAuth withheld-code cleanup unavailable")
      }
      throw error
    }
  }

  private async token(request: Request): Promise<Response> {
    const parsed = await readTokenRequest(request, this.#config.resource)
    await this.client(parsed.clientId, "host")
    return this.#tokenFlow.run({ clientId: parsed.clientId }, async () => {
      const response = await this.#auth.handler(parsed.request)
      if (!response.ok) return response
      const current = this.#tokenFlow.getStore()
      if (!current?.grant || !current.scopes || !current.verified)
        throw oauthError("invalid_grant")
      // Close the window between SDK issuance and disconnect; do not deliver
      // the returned tokens if this grant is no longer authorized.
      await this.#lifecycle.requireActive(
        current.grant.grantId,
        current.grant.userId,
        current.grant.clientId,
        current.scopes
      )
      return response
    })
  }

  // Not a generic introspection endpoint. Only a preregistered server verifier
  // can call the provider, which authenticates its secret and resource link.
  async verifyAccessToken(
    token: string,
    verifier: { clientId: string; clientSecret: string }
  ): Promise<
    | (VerifiedMcpToken & {
        expiresAt: number
        resource: string
        hostScopes: readonly string[]
      })
    | null
  > {
    await this.client(verifier.clientId, "resource-verifier")
    const payload = await this.#auth.api.oauth2Introspect({
      body: {
        token,
        token_type_hint: "access_token",
        client_id: verifier.clientId,
        client_secret: verifier.clientSecret,
      },
    })
    if (payload.active !== true) return null
    if (
      payload.iss !== this.#config.issuer ||
      typeof payload.exp !== "number" ||
      !Number.isFinite(payload.exp) ||
      payload.exp <= Math.floor(Date.now() / 1000) ||
      !(
        payload.aud === this.#config.resource ||
        (Array.isArray(payload.aud) &&
          payload.aud.length === 1 &&
          payload.aud[0] === this.#config.resource)
      ) ||
      payload.token_type !== "Bearer" ||
      payload.cnf !== undefined ||
      typeof payload.client_id !== "string" ||
      typeof payload.sub !== "string" ||
      typeof payload.scope !== "string" ||
      typeof payload.gloria_grant_id !== "string" ||
      typeof payload.gloria_church_id !== "string"
    )
      return null
    try {
      const host = await this.client(payload.client_id, "host")
      const scopes = parseScopes(payload.scope)
      const grant = await this.#lifecycle.requireActive(
        payload.gloria_grant_id,
        payload.sub,
        payload.client_id,
        scopes
      )
      if (grant.churchId !== payload.gloria_church_id) return null
      return {
        grantId: grant.grantId,
        userId: grant.userId,
        churchId: grant.churchId,
        clientId: grant.clientId,
        scopes,
        hostScopes: Array.isArray(host.scopes) ? host.scopes : [],
        expiresAt: payload.exp,
        resource: this.#config.resource,
      }
    } catch (error) {
      if (
        error instanceof McpAuthorizationError ||
        (error instanceof APIError && error.statusCode < 500)
      )
        return null
      throw error
    }
  }

  async disconnect(headers: Headers, grantId: string): Promise<void> {
    const session = await this.session(headers)
    await this.#lifecycle.disconnect(session.userId, grantId)
  }

  async close(): Promise<void> {
    await this.#storage.close()
  }
}
