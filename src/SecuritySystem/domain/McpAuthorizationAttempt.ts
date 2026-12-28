import { randomUUID } from "node:crypto"
import {
  AggregateRoot,
  type AggregateRelations,
} from "@abejarano/ts-mongodb-criteria"
import { McpAuthorizationError } from "./exceptions/McpAuthorizationError"
import type { McpGrantReference } from "./McpGrant"

export const MCP_ATTEMPT_TTL_SECONDS = 600
const TOMBSTONE_TTL_MS = 24 * 60 * 60 * 1000

export type McpAuthorizationRequest = {
  clientId: string
  redirectUri: string
  resource: string
  scopes: string[]
  codeChallenge: string
  // OAuth state is optional; null denotes absence, never an empty string.
  state: string | null
}

export type McpAttemptBinding = McpGrantReference & { sessionId: string }

export enum McpAttemptStatus {
  STARTED = "STARTED",
  BOUND = "BOUND",
  CLAIMED = "CLAIMED",
  COMPLETED = "COMPLETED",
  CANCELLED = "CANCELLED",
}

export type McpAuthorizationAttemptPrimitives = McpAuthorizationRequest & {
  attemptId: string
  status: McpAttemptStatus
  // Absent binding before login; no grant may be issued from STARTED.
  binding: McpAttemptBinding | null
  consentedScopes: string[] | null
  expiresAt: Date
  createdAt: Date
  // Only never-bound or terminal attempts can be TTL eligible. Binding
  // clears purgeAt atomically with grant insertion.
  purgeAt: Date | null
}

export function sameScopes(
  a: readonly string[],
  b: readonly string[]
): boolean {
  return (
    a.length === b.length &&
    new Set(a).size === a.length &&
    new Set(b).size === b.length &&
    a.every((scope) => b.includes(scope))
  )
}

export class McpAuthorizationAttempt extends AggregateRoot {
  private data: McpAuthorizationAttemptPrimitives

  static collectionName(): string {
    return "mcp_authorization_attempts"
  }
  static relations(): AggregateRelations {
    return {}
  }

  static create(request: McpAuthorizationRequest): McpAuthorizationAttempt {
    const now = new Date()
    return McpAuthorizationAttempt.fromPrimitives({
      ...request,
      attemptId: randomUUID(),
      status: McpAttemptStatus.STARTED,
      binding: null,
      consentedScopes: null,
      expiresAt: new Date(now.getTime() + MCP_ATTEMPT_TTL_SECONDS * 1000),
      createdAt: now,
      purgeAt: new Date(
        now.getTime() + MCP_ATTEMPT_TTL_SECONDS * 1000 + TOMBSTONE_TTL_MS
      ),
    })
  }

  static fromPrimitives(
    data: McpAuthorizationAttemptPrimitives
  ): McpAuthorizationAttempt {
    const attempt = new McpAuthorizationAttempt()
    attempt.data = {
      ...data,
      scopes: [...data.scopes],
      binding: data.binding ? { ...data.binding } : null,
      consentedScopes: data.consentedScopes ? [...data.consentedScopes] : null,
    }
    return attempt
  }

  assertLive(status: McpAttemptStatus): void {
    if (
      this.data.status !== status ||
      this.data.expiresAt.getTime() <= Date.now()
    ) {
      throw new McpAuthorizationError("MCP_INVALID_GRANT")
    }
  }

  matchesRequest(request: McpAuthorizationRequest, consented = false): boolean {
    const data = this.data
    const scopes = consented ? data.consentedScopes : data.scopes
    return (
      !!scopes &&
      data.clientId === request.clientId &&
      data.redirectUri === request.redirectUri &&
      data.resource === request.resource &&
      data.codeChallenge === request.codeChallenge &&
      data.state === request.state &&
      sameScopes(scopes, request.scopes)
    )
  }

  bind(binding: McpAttemptBinding): void {
    this.assertLive(McpAttemptStatus.STARTED)
    if (binding.clientId !== this.data.clientId || !binding.sessionId) {
      throw new McpAuthorizationError("MCP_INVALID_GRANT")
    }
    this.data.binding = { ...binding }
    this.data.status = McpAttemptStatus.BOUND
    this.data.purgeAt = null
  }

  assertBinding(
    userId: string,
    churchId: string,
    sessionId: string
  ): McpAttemptBinding {
    const binding = this.data.binding
    if (
      !binding ||
      binding.userId !== userId ||
      binding.churchId !== churchId ||
      binding.sessionId !== sessionId
    ) {
      throw new McpAuthorizationError("MCP_INVALID_GRANT")
    }
    return { ...binding }
  }

  claim(scopes: string[]): void {
    this.assertLive(McpAttemptStatus.BOUND)
    if (
      !scopes.length ||
      new Set(scopes).size !== scopes.length ||
      !scopes.every((scope) => this.data.scopes.includes(scope))
    ) {
      throw new McpAuthorizationError("MCP_SCOPE_NOT_GRANTED")
    }
    this.data.consentedScopes = [...scopes]
    this.data.status = McpAttemptStatus.CLAIMED
  }

  complete(): void {
    this.assertLive(McpAttemptStatus.CLAIMED)
    this.data.status = McpAttemptStatus.COMPLETED
    this.data.purgeAt = new Date(
      Math.max(Date.now(), this.data.expiresAt.getTime()) + TOMBSTONE_TTL_MS
    )
  }

  cancel(): void {
    if (
      ![
        McpAttemptStatus.STARTED,
        McpAttemptStatus.BOUND,
        McpAttemptStatus.CLAIMED,
      ].includes(this.data.status)
    ) {
      throw new McpAuthorizationError("MCP_INVALID_GRANT")
    }
    this.data.status = McpAttemptStatus.CANCELLED
    this.data.purgeAt = new Date(
      Math.max(Date.now(), this.data.expiresAt.getTime()) + TOMBSTONE_TTL_MS
    )
  }

  toPrimitives(): McpAuthorizationAttemptPrimitives {
    return {
      ...this.data,
      scopes: [...this.data.scopes],
      binding: this.data.binding ? { ...this.data.binding } : null,
      consentedScopes: this.data.consentedScopes
        ? [...this.data.consentedScopes]
        : null,
    }
  }
}
