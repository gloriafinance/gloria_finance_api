import { FindChurchById } from "@/Church/applications/church/FindChurchById"
import { McpIncomeOperationMongoRepository } from "@/Financial/infrastructure/persistence/McpIncomeOperationMongoRepository"
import { MCP_INCOME_TOOL_POLICY } from "../mcp/McpIncomeToolPolicy"
import { ChurchMongoRepository } from "@/Church/infrastructure/persistence/ChurchMongoRepository"
import { CacheProviderService } from "@/Shared/infrastructure/services/CacheProvider.service"
import { MakeLogin } from "../../applications/MakeLogin"
import {
  AuthenticateMcpUser,
  type McpLoginRequest,
} from "../../applications/mcp/AuthenticateMcpUser"
import {
  AuthorizeMcpTool,
  type McpToolRequirement,
  type VerifiedMcpToken,
} from "../../applications/mcp/AuthorizeMcpTool"
import { ListMcpConnections } from "../../applications/mcp/ListMcpConnections"
import { McpAuthorizationLifecycle } from "../../applications/mcp/McpAuthorizationLifecycle"
import { ResolveMcpIdentity } from "../../applications/mcp/ResolveMcpIdentity"
import { AuthorizationService } from "../../applications/rbac/AuthorizationService"
import { PasswordAdapter } from "../adapters/Password.adapter"
import { McpAuthorizationAttemptMongoRepository } from "../persistence/McpAuthorizationAttemptMongoRepository"
import { McpGrantMongoRepository } from "../persistence/McpGrantMongoRepository"
import { McpMongoPolicy } from "../persistence/McpMongoPolicy"
import { PermissionMongoRepository } from "../persistence/PermissionMongoRepository"
import { RolePermissionMongoRepository } from "../persistence/RolePermissionMongoRepository"
import { UserAssignmentMongoRepository } from "../persistence/UserAssignmentMongoRepository"
import { UserMongoRepository } from "../persistence/UserMongoRepository"
import { McpOAuthProvider } from "./McpOAuthProvider"
import type { McpClientRegistration, McpOAuthConfig } from "./McpOAuthConfig"

/** The composition used by the future HTTP boundary. No injected fake dependencies. */
export class McpSecurity {
  #closed = false
  #policy: McpMongoPolicy
  #provider: McpOAuthProvider
  #toolAuthorization: AuthorizeMcpTool
  private constructor(
    policy: McpMongoPolicy,
    provider: McpOAuthProvider,
    toolAuthorization: AuthorizeMcpTool
  ) {
    this.#policy = policy
    this.#provider = provider
    this.#toolAuthorization = toolAuthorization
  }

  static async open(config: McpOAuthConfig): Promise<McpSecurity> {
    const policy = await McpMongoPolicy.open()
    const users = UserMongoRepository.getInstance()
    const churches = ChurchMongoRepository.getInstance()
    const grants = McpGrantMongoRepository.getInstance()
    const attempts = McpAuthorizationAttemptMongoRepository.getInstance()
    // Preview must not trigger Criteria's lazy DDL after a cold start with
    // previously persisted attempts. Use the existing repository indexes.
    await users.initializeIndexes()
    await churches.initializeIndexes()
    await grants.initializeIndexes()
    await attempts.initializeIndexes()
    if (config.scopes.includes(MCP_INCOME_TOOL_POLICY.scope)) {
      await McpIncomeOperationMongoRepository.getInstance().initializeIndexes()
    }
    await policy.assertCurrent()
    const identity = new ResolveMcpIdentity(users, churches)
    const authentication = new AuthenticateMcpUser(
      new MakeLogin(users, new PasswordAdapter()),
      identity
    )
    const lifecycle = new McpAuthorizationLifecycle(attempts, grants, identity)
    const authorization = new AuthorizationService(
      UserAssignmentMongoRepository.getInstance(),
      RolePermissionMongoRepository.getInstance(),
      PermissionMongoRepository.getInstance(),
      CacheProviderService.getInstance()
    )
    const provider = await McpOAuthProvider.open(
      config,
      {
        authentication,
        identity,
        lifecycle,
        findChurch: new FindChurchById(churches),
        listConnections: new ListMcpConnections(grants, identity),
      },
      policy.topology
    )
    try {
      await policy.assertCurrent()
      return new McpSecurity(
        policy,
        provider,
        new AuthorizeMcpTool(grants, identity, authorization)
      )
    } catch (error) {
      await provider.close()
      throw error
    }
  }

  private async current<T>(work: () => Promise<T>): Promise<T> {
    if (this.#closed) throw new Error("MCP security closed")
    await this.#policy.assertCurrent()
    const result = await work()
    await this.#policy.assertCurrent()
    if (this.#closed) throw new Error("MCP security closed")
    return result
  }

  login(request: McpLoginRequest) {
    return this.current(() => this.#provider.login(request))
  }
  preregister(headers: Headers, request: McpClientRegistration) {
    return this.current(() => this.#provider.preregister(headers, request))
  }
  metadata() {
    return this.current(() => this.#provider.metadata())
  }
  preview(kind: "login" | "consent", query: string, headers: Headers) {
    return this.current(() => this.#provider.preview(kind, query, headers))
  }
  connections(headers: Headers, after: string | null) {
    return this.current(() => this.#provider.connections(headers, after))
  }
  handle(request: Request) {
    return this.current(() => this.#provider.handle(request))
  }
  verifyAccessToken(
    token: string,
    verifier: { clientId: string; clientSecret: string }
  ) {
    return this.current(() => this.#provider.verifyAccessToken(token, verifier))
  }
  authorizeTool(token: VerifiedMcpToken, requirement: McpToolRequirement) {
    return this.current(() =>
      this.#toolAuthorization.execute(token, requirement)
    )
  }
  authorizeCatalog(
    token: VerifiedMcpToken,
    requirements: readonly McpToolRequirement[]
  ) {
    return this.current(() =>
      this.#toolAuthorization.catalog(token, requirements)
    )
  }
  // Business reads must use the same verified ERP client as authorization.
  // A replaced/closed client discards the result before it reaches the SDK.
  runAuthorizedTool<T>(work: () => Promise<T>): Promise<T> {
    return this.current(work)
  }
  disconnect(headers: Headers, grantId: string) {
    return this.current(() => this.#provider.disconnect(headers, grantId))
  }

  async close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    // The REST bootstrap owns the ERP client; close only the provider's pool.
    await this.#provider.close()
  }
}
