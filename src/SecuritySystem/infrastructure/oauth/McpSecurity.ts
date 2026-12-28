import { ManageMcpPurchaseOperation } from "@/Purchases/applications/ManageMcpPurchaseOperation"
import { McpPurchaseOperationMongoRepository } from "@/Purchases/infrastructure/persistence/McpPurchaseOperationMongoRepository"
import { PurchaseMongoRepository } from "@/Purchases/infrastructure/persistence/PurchaseMongoRepository"
import { createRecordPurchase } from "@/Purchases/infrastructure/factories/PurchaseUseCaseFactory"
import { StorageProviderService } from "@/Shared/infrastructure"
import { MCP_PURCHASE_TOOL_POLICY } from "../mcp/McpPurchaseToolPolicy"
import { FindChurchById } from "@/Church/applications/church/FindChurchById"
import { ManageMcpIncomeOperation } from "@/Financial/applications/financeRecord/ManageMcpIncomeOperation"
import { createCreateFinancialRecord } from "@/Financial/infrastructure/factories/FinancialRecordUseCaseFactory"
import { AvailabilityAccountMongoRepository } from "@/FinanceConfig/infrastructure/presistence/AvailabilityAccountMongoRepository"
import { FinancialConceptMongoRepository } from "@/FinanceConfig/infrastructure/presistence/FinancialConceptMongoRepository"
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
  #purchase: ManageMcpPurchaseOperation | null
  #income: ManageMcpIncomeOperation | null
  private constructor(
    policy: McpMongoPolicy,
    provider: McpOAuthProvider,
    toolAuthorization: AuthorizeMcpTool,
    income: ManageMcpIncomeOperation | null,
    purchase: ManageMcpPurchaseOperation | null
  ) {
    this.#policy = policy
    this.#provider = provider
    this.#toolAuthorization = toolAuthorization
    this.#income = income
    this.#purchase = purchase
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
    if (config.scopes.includes(MCP_PURCHASE_TOOL_POLICY.scope)) {
      await McpPurchaseOperationMongoRepository.getInstance().initializeIndexes()
      await PurchaseMongoRepository.getInstance().initializeIndexes()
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
      const toolAuthorization = new AuthorizeMcpTool(
        grants,
        identity,
        authorization
      )
      return new McpSecurity(
        policy,
        provider,
        toolAuthorization,
        config.scopes.includes(MCP_INCOME_TOOL_POLICY.scope)
          ? new ManageMcpIncomeOperation(
              McpIncomeOperationMongoRepository.getInstance(),
              identity,
              toolAuthorization,
              MCP_INCOME_TOOL_POLICY,
              AvailabilityAccountMongoRepository.getInstance(),
              FinancialConceptMongoRepository.getInstance(),
              createCreateFinancialRecord()
            )
          : null,
        config.scopes.includes(MCP_PURCHASE_TOOL_POLICY.scope)
          ? new ManageMcpPurchaseOperation(
              McpPurchaseOperationMongoRepository.getInstance(),
              identity,
              toolAuthorization,
              MCP_PURCHASE_TOOL_POLICY,
              createRecordPurchase(),
              StorageProviderService.getInstance()
            )
          : null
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

  private incomeSession<T>(
    headers: Headers,
    work: (income: ManageMcpIncomeOperation, userId: string) => Promise<T>
  ): Promise<T | null> {
    return this.current(async () => {
      if (!this.#income) throw new Error("Income interaction unavailable")
      const userId = await this.#provider.authenticatedUser(headers)
      return userId ? work(this.#income, userId) : null
    })
  }

  previewIncome(headers: Headers, operationId: string) {
    return this.incomeSession(headers, (income, userId) =>
      income.preview(userId, operationId)
    )
  }

  confirmIncome(headers: Headers, operationId: string) {
    return this.incomeSession(headers, (income, userId) =>
      income.confirm(userId, operationId)
    )
  }

  cancelIncome(headers: Headers, operationId: string) {
    return this.incomeSession(headers, (income, userId) =>
      income.cancel(userId, operationId)
    )
  }

  private purchaseSession<T>(
    headers: Headers,
    work: (purchase: ManageMcpPurchaseOperation, userId: string) => Promise<T>
  ): Promise<T | null> {
    return this.current(async () => {
      if (!this.#purchase) throw new Error("Purchase interaction unavailable")
      const userId = await this.#provider.authenticatedUser(headers)
      return userId ? work(this.#purchase, userId) : null
    })
  }

  previewPurchase(headers: Headers, operationId: string) {
    return this.purchaseSession(headers, (purchase, userId) =>
      purchase.preview(userId, operationId)
    )
  }
  confirmPurchase(headers: Headers, operationId: string, invoice: File) {
    return this.purchaseSession(headers, (purchase, userId) =>
      purchase.confirm(userId, operationId, invoice)
    )
  }
  cancelPurchase(headers: Headers, operationId: string) {
    return this.purchaseSession(headers, (purchase, userId) =>
      purchase.cancel(userId, operationId)
    )
  }

  async close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    // The REST bootstrap owns the ERP client; close only the provider's pool.
    await this.#provider.close()
  }
}
