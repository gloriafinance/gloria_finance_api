import { CreateScheduleEvent } from "@/Schedule/application/CreateScheduleEvent"
import { ScheduleEventMongoRepository } from "@/Schedule/infrastructure/persistence/ScheduleEventMongoRepository"
import {
  MemberMongoRepository,
  ChurchDepartmentMongoRepository,
} from "@/Church/infrastructure"
import { McpAgendaOperationMongoRepository } from "../persistence/McpAgendaOperationMongoRepository"
import { MCP_AGENDA_CREATE_POLICY } from "../mcp/McpAgendaToolPolicy"
import { createMcpAgendaTools } from "../mcp/McpAgendaTools"
import { BankMongoRepository } from "@/Banking/infrastructure/persistence/BankMongoRepository"
import { FinanceRecordMongoRepository } from "@/Financial/infrastructure/persistence/FinanceRecordMongoRepository"
import { StorageProviderService } from "@/Shared/infrastructure"
import { McpPurchasePreparation } from "../mcp/McpPurchasePreparation"
import { createMcpPurchaseTools } from "../mcp/McpPurchaseTools"
import { McpPurchaseOperationMongoRepository } from "../persistence/McpPurchaseOperationMongoRepository"
import { MCP_PURCHASE_TOOL_POLICY } from "../mcp/McpPurchaseToolPolicy"
import { FindChurchById } from "@/Church/applications/church/FindChurchById"
import { McpExpensePreparation } from "../mcp/McpExpensePreparation"
import { createGloriaMcpExpenseCatalog } from "../mcp/McpExpenseTools"
import {
  SearchAvailabilityAccount,
  FindFinancialConceptByChurchIdAndFinancialConceptId,
  FindCostCenterByCostCenterId,
} from "@/FinanceConfig/applications"
import { McpExpenseOperationMongoRepository } from "../persistence/McpExpenseOperationMongoRepository"
import { FinancialConfigurationMongoRepository } from "@/FinanceConfig/infrastructure/presistence/FinancialConfigurationMongoRepository"
import { MCP_EXPENSE_TOOL_POLICY } from "../mcp/McpExpenseToolPolicy"
import { ManageMcpIncomeOperation } from "@/Financial/applications/financeRecord/ManageMcpIncomeOperation"
import { createCreateFinancialRecord } from "@/Financial/infrastructure/factories/FinancialRecordUseCaseFactory"
import { AvailabilityAccountMongoRepository } from "@/FinanceConfig/infrastructure/presistence/AvailabilityAccountMongoRepository"
import { FinancialConceptMongoRepository } from "@/FinanceConfig/infrastructure/presistence/FinancialConceptMongoRepository"
import { McpIncomeOperationMongoRepository } from "@/Financial/infrastructure/persistence/McpIncomeOperationMongoRepository"
import {
  MCP_INCOME_TOOL_POLICY,
  MCP_INCOME_RECORD_TOOL_POLICY,
  MCP_INCOME_BANK_TOOL_POLICY,
} from "../mcp/McpIncomeToolPolicy"
import { createGloriaMcpIncomeCatalog } from "../mcp/GloriaMcpIncomeCatalog"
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
import type {
  McpClientRegistration,
  McpClientScopeUpdate,
  McpOAuthConfig,
} from "./McpOAuthConfig"

/** The composition used by the future HTTP boundary. No injected fake dependencies. */
export class McpSecurity {
  #closed = false
  #policy: McpMongoPolicy
  #provider: McpOAuthProvider
  #toolAuthorization: AuthorizeMcpTool
  #expense: McpExpensePreparation | null
  #purchase: McpPurchasePreparation | null
  #income: ManageMcpIncomeOperation | null
  private constructor(
    policy: McpMongoPolicy,
    provider: McpOAuthProvider,
    toolAuthorization: AuthorizeMcpTool,
    income: ManageMcpIncomeOperation | null,
    expense: McpExpensePreparation | null,
    purchase: McpPurchasePreparation | null
  ) {
    this.#policy = policy
    this.#provider = provider
    this.#toolAuthorization = toolAuthorization
    this.#income = income
    this.#expense = expense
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
    if (config.scopes.includes(MCP_EXPENSE_TOOL_POLICY.scope)) {
      await McpExpenseOperationMongoRepository.getInstance().initializeIndexes()
    }
    if (config.scopes.includes(MCP_PURCHASE_TOOL_POLICY.scope)) {
      await McpPurchaseOperationMongoRepository.getInstance().initializeIndexes()
    }
    if (config.scopes.includes(MCP_AGENDA_CREATE_POLICY.scope)) {
      await McpAgendaOperationMongoRepository.getInstance().initializeIndexes()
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
              createCreateFinancialRecord(),
              BankMongoRepository.getInstance(),
              FinanceRecordMongoRepository.getInstance(),
              {
                deleteFile: (path) =>
                  StorageProviderService.getInstance().deleteFile(path),
              },
              MCP_INCOME_RECORD_TOOL_POLICY,
              MCP_INCOME_BANK_TOOL_POLICY
            )
          : null,
        config.scopes.includes(MCP_EXPENSE_TOOL_POLICY.scope)
          ? new McpExpensePreparation(
              McpExpenseOperationMongoRepository.getInstance(),
              identity,
              toolAuthorization,
              MCP_EXPENSE_TOOL_POLICY,
              new SearchAvailabilityAccount(
                AvailabilityAccountMongoRepository.getInstance()
              ),
              new FindFinancialConceptByChurchIdAndFinancialConceptId(
                FinancialConceptMongoRepository.getInstance()
              ),
              new FindCostCenterByCostCenterId(
                FinancialConfigurationMongoRepository.getInstance()
              ),
              createCreateFinancialRecord()
            )
          : null,
        config.scopes.includes(MCP_PURCHASE_TOOL_POLICY.scope)
          ? new McpPurchasePreparation(
              McpPurchaseOperationMongoRepository.getInstance(),
              identity,
              toolAuthorization,
              MCP_PURCHASE_TOOL_POLICY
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
  extendHostScopes(headers: Headers, request: McpClientScopeUpdate) {
    return this.current(() => this.#provider.extendHostScopes(headers, request))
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
    requirements: readonly McpToolRequirement[],
    stepUpScopes: readonly string[] = []
  ) {
    return this.current(() =>
      this.#toolAuthorization.catalog(token, requirements, stepUpScopes)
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

  agendaTools() {
    const members = MemberMongoRepository.getInstance()
    const departments = ChurchDepartmentMongoRepository.getInstance()
    return createMcpAgendaTools(
      McpAgendaOperationMongoRepository.getInstance(),
      members,
      departments,
      new CreateScheduleEvent(
        ScheduleEventMongoRepository.getInstance(),
        ChurchMongoRepository.getInstance(),
        members,
        departments
      )
    )
  }

  incomeTools(confirmationPage: URL, recordEnabled = false) {
    if (!this.#income) throw new Error("Income interaction unavailable")
    return createGloriaMcpIncomeCatalog(
      confirmationPage,
      recordEnabled ? this.#income : undefined
    )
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

  expenseTools(confirmationPage: URL, expenseRecordEnabled = false) {
    if (!this.#expense) throw new Error("Expense interaction unavailable")
    return createGloriaMcpExpenseCatalog(
      this.#expense,
      confirmationPage,
      expenseRecordEnabled
    )
  }

  private expenseSession<T>(
    headers: Headers,
    work: (expense: McpExpensePreparation, userId: string) => Promise<T>
  ): Promise<T | null> {
    return this.current(async () => {
      if (!this.#expense) throw new Error("Expense interaction unavailable")
      const userId = await this.#provider.authenticatedUser(headers)
      return userId ? work(this.#expense, userId) : null
    })
  }

  previewExpense(headers: Headers, operationId: string) {
    return this.expenseSession(headers, (expense, userId) =>
      expense.preview(userId, operationId)
    )
  }

  confirmExpense(headers: Headers, operationId: string) {
    return this.expenseSession(headers, (expense, userId) =>
      expense.confirm(userId, operationId)
    )
  }

  cancelExpense(headers: Headers, operationId: string) {
    return this.expenseSession(headers, (expense, userId) =>
      expense.cancel(userId, operationId)
    )
  }

  purchaseTools(confirmationPage: URL, recordEnabled = false) {
    if (!this.#purchase) throw new Error("Purchase interaction unavailable")
    return createMcpPurchaseTools(
      this.#purchase,
      confirmationPage,
      recordEnabled
    )
  }

  private purchaseSession<T>(
    headers: Headers,
    work: (purchase: McpPurchasePreparation, userId: string) => Promise<T>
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
  confirmPurchase(headers: Headers, operationId: string, invoice?: File) {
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
