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
  readonly scope: string
  readonly permissionsAnyOf: readonly [string, ...string[]]
}

function isExactRequirementCode(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[\x21-\x7e]+$/.test(value) &&
    !/[*?]/.test(value)
  )
}

// Registration is an owned boundary: reject malformed policies and take a
// defensive immutable copy, including the OR list. No wildcard inference.
export function defineMcpToolRequirement(
  input: McpToolRequirement
): McpToolRequirement {
  if (
    !input ||
    Object.keys(input).length !== 2 ||
    !Object.hasOwn(input, "scope") ||
    !Object.hasOwn(input, "permissionsAnyOf") ||
    !isExactRequirementCode(input.scope) ||
    input.scope === "offline_access" ||
    !Array.isArray(input.permissionsAnyOf)
  ) {
    throw new Error("Invalid MCP tool requirement")
  }
  const [first, ...rest] = input.permissionsAnyOf
  const permissions = [first, ...rest]
  if (
    !permissions.every(isExactRequirementCode) ||
    new Set(permissions).size !== permissions.length
  ) {
    throw new Error("Invalid MCP tool requirement")
  }
  return Object.freeze({
    scope: input.scope,
    permissionsAnyOf: Object.freeze([first, ...rest] as const),
  })
}

export type McpToolDecision = "allowed" | "scope" | "permission" | "step_up"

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
  ): Promise<McpGrantReference> {
    const identity = await this.authorize(token, token.scopes, requirement)
    return {
      userId: identity.userId,
      churchId: identity.churchId,
      grantId: token.grantId,
      clientId: token.clientId,
    }
  }

  // First-party user session plus a server-owned persisted reference. No
  // OAuth token is manufactured; scope comes exclusively from the policy.
  async authorizeHuman(
    actor: McpIdentity,
    binding: Pick<McpGrantReference, "grantId" | "clientId">,
    requirement: McpToolRequirement
  ): Promise<void> {
    await this.authorize(
      {
        userId: actor.userId,
        churchId: actor.churchId,
        grantId: binding.grantId,
        clientId: binding.clientId,
      },
      [requirement.scope],
      requirement,
      actor
    )
  }

  private async authorize(
    reference: McpGrantReference,
    scopes: readonly string[],
    requirement: McpToolRequirement,
    actor?: McpIdentity
  ): Promise<McpIdentity> {
    const { identity, decisions } = await this.evaluate(
      reference,
      scopes,
      [requirement],
      actor
    )
    if (decisions[0] === "scope")
      throw new McpAuthorizationError("MCP_SCOPE_NOT_GRANTED")
    if (decisions[0] !== "allowed")
      throw new McpAuthorizationError("MCP_PERMISSION_DENIED")
    return identity
  }

  // One fresh authorization context per set of server-defined requirements.
  // Decisions retain the order of the input; no decision is cached/reused by a call.
  async catalog(
    token: VerifiedMcpToken,
    requirements: readonly McpToolRequirement[],
    stepUpScopes: readonly string[] = []
  ): Promise<McpToolDecision[]> {
    return (
      await this.evaluate(
        token,
        token.scopes,
        requirements,
        undefined,
        stepUpScopes
      )
    ).decisions
  }

  private async evaluate(
    reference: McpGrantReference,
    scopes: readonly string[],
    requirements: readonly McpToolRequirement[],
    actor?: McpIdentity,
    stepUpScopes: readonly string[] = []
  ): Promise<{ identity: McpIdentity; decisions: McpToolDecision[] }> {
    const grant = await this.grants.one({ grantId: reference.grantId })
    if (!grant || !grant.isActive() || !grant.matches(reference)) {
      throw new McpAuthorizationError("MCP_INVALID_GRANT")
    }
    if (!grant.hasScopes(scopes)) {
      throw new McpAuthorizationError("MCP_SCOPE_NOT_GRANTED")
    }
    const identity = actor ?? (await this.identity.execute(reference.userId))
    if (!actor && identity.churchId !== reference.churchId) {
      throw new McpAuthorizationError("MCP_IDENTITY_NOT_ALLOWED")
    }
    const permissions = requirements.some(
      (requirement) =>
        scopes.includes(requirement.scope) ||
        stepUpScopes.includes(requirement.scope)
    )
      ? (
          await this.authorization.resolveAuthorizationFresh(
            identity.churchId,
            identity.userId
          )
        ).permissions
      : []
    const decisions = requirements.map((requirement): McpToolDecision => {
      const hasScope = scopes.includes(requirement.scope)
      const mayStepUp = stepUpScopes.includes(requirement.scope)
      if (!hasScope && !mayStepUp) return "scope"
      if (
        !requirement.permissionsAnyOf.some((permission) =>
          permissions.includes(permission)
        )
      )
        return "permission"
      return hasScope ? "allowed" : "step_up"
    })
    // A disconnect may have completed during the identity/RBAC lookups.
    const current = await this.grants.one({ grantId: reference.grantId })
    if (
      !current ||
      !current.isActive() ||
      !current.matches(reference) ||
      !current.hasScopes(scopes)
    ) {
      throw new McpAuthorizationError("MCP_INVALID_GRANT")
    }
    return { identity, decisions }
  }
}
