import { randomUUID } from "node:crypto"
import { oauthProvider } from "@better-auth/oauth-provider"
import { betterAuth } from "better-auth"
import { APIError } from "better-auth/api"
import type {
  AuthenticateMcpUser,
  McpLoginRequest,
} from "../../applications/mcp/AuthenticateMcpUser"
import type { ResolveMcpIdentity } from "../../applications/mcp/ResolveMcpIdentity"
import { McpOAuthStorage } from "./McpOAuthStorage"
import {
  mcpOAuthConfigSchema,
  mcpClientRegistrationSchema,
  type McpOAuthConfig,
  type McpClientRegistration,
  type McpRegisteredClient,
} from "./McpOAuthConfig"
import { gloriaLoginPlugin } from "./GloriaLoginPlugin"
import { McpAuthorizationError } from "../../domain/exceptions/McpAuthorizationError"

type Dependencies = {
  authentication: AuthenticateMcpUser
  identity: ResolveMcpIdentity
}

function createProvider(
  config: McpOAuthConfig,
  dependencies: Dependencies,
  storage: McpOAuthStorage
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
      oauthProvider({
        disableJwtPlugin: true,
        scopes: config.scopes,
        grantTypes: ["authorization_code", "refresh_token"],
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
        clientReference: () => "gloria-mcp",
        clientPrivileges: async ({ action, user }) =>
          action === "create" && (await isOperator(user?.id)),
        resourcePrivileges: async ({ action, user, resourceId }) =>
          action === "link" &&
          resourceId === config.resource &&
          (await isOperator(user?.id)),
      }),
      gloriaLoginPlugin(dependencies.authentication),
    ],
  })
}

/**
 * Internal AS infrastructure, deliberately not an HTTP handler. No access to
 * the provider's authorize/token/consent routes until DEV-02.2B completes.
 */
export class McpOAuthProvider {
  #auth: ReturnType<typeof createProvider>
  #storage: McpOAuthStorage
  #config: McpOAuthConfig

  private constructor(
    auth: ReturnType<typeof createProvider>,
    storage: McpOAuthStorage,
    config: McpOAuthConfig
  ) {
    this.#auth = auth
    this.#storage = storage
    this.#config = config
  }

  static async open(
    input: McpOAuthConfig,
    dependencies: Dependencies
  ): Promise<McpOAuthProvider> {
    const parsed = mcpOAuthConfigSchema.safeParse(input)
    if (!parsed.success) throw new Error("Invalid MCP OAuth configuration")
    const config = parsed.data
    const storage = await McpOAuthStorage.open(config.mongoUri)
    try {
      const auth = createProvider(config, dependencies, storage)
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
      return new McpOAuthProvider(auth, storage, config)
    } catch {
      await storage.close()
      throw new Error("MCP OAuth provider initialization failed")
    }
  }

  async login(request: McpLoginRequest): Promise<Response> {
    return this.#auth.api.gloriaLogin({ body: request, asResponse: true })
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

  async close(): Promise<void> {
    await this.#storage.close()
  }
}
