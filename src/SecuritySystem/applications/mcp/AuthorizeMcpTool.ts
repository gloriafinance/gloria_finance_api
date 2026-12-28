import type { McpGrantReference } from "../../domain/McpGrant"
import type { IMcpGrantRepository } from "../../domain/interfaces/McpGrantRepository.interface"
import { McpAuthorizationError } from "../../domain/exceptions/McpAuthorizationError"
import type { AuthorizationService } from "../rbac/AuthorizationService"
import type { McpIdentity, ResolveMcpIdentity } from "./ResolveMcpIdentity"

// This is NOT a token parser. The future OAuth adapter verifies the
// signature/introspection, issuer, resource, client and expiry first.
export type VerifiedMcpToken = McpGrantReference & { scopes: string[] }

// Defined by the server's tool registration, never by MCP arguments.
export type McpToolRequirement = {
  scope: string
  permission: string
}

export class AuthorizeMcpTool {
  constructor(
    private readonly grants: IMcpGrantRepository,
    private readonly identity: ResolveMcpIdentity,
    private readonly authorization: Pick<
      AuthorizationService,
      "resolveAuthorizationFresh"
    >
  ) {}

  async execute(
    token: VerifiedMcpToken,
    requirement: McpToolRequirement
  ): Promise<McpIdentity> {
    const grant = await this.grants.one({ grantId: token.grantId })
    if (!grant || !grant.isActive() || !grant.matches(token)) {
      throw new McpAuthorizationError("MCP_INVALID_GRANT")
    }
    if (
      !grant.hasScopes(token.scopes) ||
      !token.scopes.includes(requirement.scope)
    ) {
      throw new McpAuthorizationError("MCP_SCOPE_NOT_GRANTED")
    }
    const identity = await this.identity.execute(token.userId)
    if (identity.churchId !== token.churchId) {
      throw new McpAuthorizationError("MCP_IDENTITY_NOT_ALLOWED")
    }
    const authorization = await this.authorization.resolveAuthorizationFresh(
      identity.churchId,
      identity.userId
    )
    if (!authorization.permissions.includes(requirement.permission)) {
      throw new McpAuthorizationError("MCP_PERMISSION_DENIED")
    }
    // A disconnect may have completed during the identity/RBAC lookups.
    const current = await this.grants.one({ grantId: token.grantId })
    if (!current || !current.isActive() || !current.matches(token)) {
      throw new McpAuthorizationError("MCP_INVALID_GRANT")
    }
    return identity
  }
}
