import { randomUUID } from "node:crypto"
import {
  AggregateRoot,
  type AggregateRelations,
} from "@abejarano/ts-mongodb-criteria"
import { McpAuthorizationError } from "./exceptions/McpAuthorizationError"

export type McpGrantBinding = {
  userId: string
  churchId: string
  clientId: string
}

export type McpGrantReference = McpGrantBinding & { grantId: string }

export enum McpGrantStatus {
  PENDING = "PENDING",
  ACTIVE = "ACTIVE",
  REVOKED = "REVOKED",
}

export type McpGrantPrimitives = McpGrantReference & {
  status: McpGrantStatus
  scopes: string[]
  createdAt: Date
  updatedAt: Date
}

function hasValidMcpScopes(scopes: readonly string[]): boolean {
  // OAuth scope-token (RFC 6749 §3.3): no whitespace, quotes or backslashes.
  return (
    scopes.length > 0 &&
    new Set(scopes).size === scopes.length &&
    scopes.every(
      (scope) => scope.length > 0 && !/[^\x21\x23-\x5B\x5D-\x7E]/.test(scope)
    )
  )
}

export class McpGrant extends AggregateRoot {
  private grantId: string
  private userId: string
  private churchId: string
  private clientId: string
  private scopes: string[]
  private status: McpGrantStatus
  private createdAt: Date
  private updatedAt: Date

  static collectionName(): string {
    return "mcp_grants"
  }

  static relations(): AggregateRelations {
    return {}
  }

  static create(binding: McpGrantBinding, requestedScopes: string[]): McpGrant {
    if (
      !binding.userId.trim() ||
      !binding.churchId.trim() ||
      !binding.clientId.trim() ||
      !hasValidMcpScopes(requestedScopes)
    ) {
      throw new McpAuthorizationError("MCP_INVALID_GRANT_INPUT")
    }

    const now = new Date()
    return McpGrant.fromPrimitives({
      ...binding,
      grantId: randomUUID(),
      status: McpGrantStatus.PENDING,
      scopes: requestedScopes,
      createdAt: now,
      updatedAt: now,
    })
  }

  static fromPrimitives(data: McpGrantPrimitives): McpGrant {
    const grant = new McpGrant()
    grant.grantId = data.grantId
    grant.userId = data.userId
    grant.churchId = data.churchId
    grant.clientId = data.clientId
    grant.status = data.status
    grant.scopes = [...data.scopes]
    grant.createdAt = data.createdAt
    grant.updatedAt = data.updatedAt
    return grant
  }

  matches(reference: McpGrantReference): boolean {
    return (
      this.grantId === reference.grantId &&
      this.userId === reference.userId &&
      this.churchId === reference.churchId &&
      this.clientId === reference.clientId
    )
  }

  isActive(): boolean {
    return this.status === McpGrantStatus.ACTIVE
  }

  isRevoked(): boolean {
    return this.status === McpGrantStatus.REVOKED
  }

  hasScopes(scopes: readonly string[]): boolean {
    return (
      hasValidMcpScopes(scopes) &&
      scopes.every((scope) => this.scopes.includes(scope))
    )
  }

  activate(consentedScopes: string[]): void {
    if (this.status !== McpGrantStatus.PENDING) {
      throw new McpAuthorizationError("MCP_GRANT_INVALID_STATE")
    }
    if (!this.hasScopes(consentedScopes)) {
      throw new McpAuthorizationError("MCP_SCOPE_NOT_GRANTED")
    }

    this.status = McpGrantStatus.ACTIVE
    this.scopes = [...consentedScopes]
    this.updatedAt = new Date()
  }

  revoke(): void {
    if (this.status !== McpGrantStatus.REVOKED) {
      this.status = McpGrantStatus.REVOKED
      this.updatedAt = new Date()
    }
  }

  toPrimitives(): McpGrantPrimitives {
    return {
      grantId: this.grantId,
      userId: this.userId,
      churchId: this.churchId,
      clientId: this.clientId,
      scopes: [...this.scopes],
      status: this.status,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
    }
  }
}
