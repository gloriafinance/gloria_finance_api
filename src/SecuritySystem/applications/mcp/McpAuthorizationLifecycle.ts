import {
  Criteria,
  Filters,
  Operator,
  Order,
  OrderTypes,
  type FilterInputValue,
} from "@abejarano/ts-mongodb-criteria"
import {
  McpAuthorizationAttempt,
  McpAttemptStatus,
  sameScopes,
  type McpAuthorizationRequest,
  type McpAttemptBinding,
} from "../../domain/McpAuthorizationAttempt"
import {
  McpGrantStatus,
  type McpGrantReference,
  type McpGrantPrimitives,
} from "../../domain/McpGrant"
import type { IMcpAuthorizationAttemptRepository } from "../../domain/interfaces/McpAuthorizationAttemptRepository.interface"
import type { IMcpGrantRepository } from "../../domain/interfaces/McpGrantRepository.interface"
import { McpAuthorizationError } from "../../domain/exceptions/McpAuthorizationError"
import type { ResolveMcpIdentity } from "./ResolveMcpIdentity"
import { ProvisionMcpGrant } from "./ProvisionMcpGrant"
import { ActivateMcpGrant } from "./ActivateMcpGrant"
import { RevokeMcpGrant } from "./RevokeMcpGrant"

export class McpAuthorizationLifecycle {
  constructor(
    private readonly attempts: IMcpAuthorizationAttemptRepository,
    private readonly grants: IMcpGrantRepository,
    private readonly identity: ResolveMcpIdentity
  ) {}

  async start(request: McpAuthorizationRequest): Promise<string> {
    const attempt = McpAuthorizationAttempt.create(request)
    await this.attempts.start(attempt)
    return attempt.toPrimitives().attemptId
  }

  async pendingLogin(
    attemptId: string,
    request: McpAuthorizationRequest
  ): Promise<void> {
    const attempt = await this.exact(attemptId)
    attempt.assertLive(McpAttemptStatus.STARTED)
    if (!attempt.matchesRequest(request))
      throw new McpAuthorizationError("MCP_INVALID_GRANT")
  }

  async bind(
    attemptId: string,
    request: McpAuthorizationRequest,
    userId: string,
    sessionId: string
  ): Promise<void> {
    const attempt = await this.exact(attemptId)
    attempt.assertLive(McpAttemptStatus.STARTED)
    if (!attempt.matchesRequest(request))
      throw new McpAuthorizationError("MCP_INVALID_GRANT")
    const identity = await this.identity.execute(userId)
    await this.expireAbandoned(
      identity.userId,
      identity.churchId,
      request.clientId
    )

    const provision = new ProvisionMcpGrant(
      {
        provision: async (grant) => {
          const reference = grant.toPrimitives()
          if (reference.churchId !== identity.churchId)
            throw new McpAuthorizationError("MCP_IDENTITY_NOT_ALLOWED")
          attempt.bind({
            grantId: reference.grantId,
            userId: reference.userId,
            churchId: reference.churchId,
            clientId: reference.clientId,
            sessionId,
          })
          await this.attempts.bind(attempt, grant)
        },
      },
      this.identity
    )
    await provision.execute({
      userId,
      clientId: request.clientId,
      requestedScopes: request.scopes,
    })
    // Confirm the persisted generation before releasing its consent URL.
    // The repository's first lookup also initializes its indexes here,
    // rather than during the read-only consent page preview.
    try {
      await this.pendingConsent(attemptId, request, userId, sessionId)
    } catch (error) {
      // The SDK may turn this error into a 4xx response. Revoke the exact
      // bound generation here, without allowing a consent URL to escape.
      try {
        await this.cancel(attemptId)
      } catch {
        // No URL is delivered; existing expired-attempt cleanup can recover
        // a pending generation when persistence becomes available again.
      }
      throw error
    }
  }

  async claim(
    attemptId: string,
    request: McpAuthorizationRequest,
    userId: string,
    sessionId: string,
    consentedScopes: string[]
  ): Promise<McpAttemptBinding> {
    const { attempt, reference } = await this.boundConsent(
      attemptId,
      request,
      userId,
      sessionId
    )
    attempt.claim(consentedScopes)
    await this.attempts.claim(attempt)
    return reference
  }

  /** Validate the live bound generation without claiming or writing it. */
  async pendingConsent(
    attemptId: string,
    request: McpAuthorizationRequest,
    userId: string,
    sessionId: string
  ): Promise<McpAttemptBinding> {
    return (await this.boundConsent(attemptId, request, userId, sessionId))
      .reference
  }

  private async boundConsent(
    attemptId: string,
    request: McpAuthorizationRequest,
    userId: string,
    sessionId: string
  ): Promise<{
    attempt: McpAuthorizationAttempt
    reference: McpAttemptBinding
  }> {
    const attempt = await this.exact(attemptId)
    attempt.assertLive(McpAttemptStatus.BOUND)
    if (!attempt.matchesRequest(request))
      throw new McpAuthorizationError("MCP_INVALID_GRANT")
    const identity = await this.identity.execute(userId)
    const reference = attempt.assertBinding(
      userId,
      identity.churchId,
      sessionId
    )
    const grant = await this.grants.one({ grantId: reference.grantId })
    if (
      !grant ||
      !grant.matches(reference) ||
      grant.toPrimitives().status !== McpGrantStatus.PENDING ||
      !sameScopes(grant.toPrimitives().scopes, request.scopes)
    ) {
      throw new McpAuthorizationError("MCP_INVALID_GRANT")
    }
    return { attempt, reference }
  }

  // Only invoked from the SDK's accepted consent continuation. No generation
  // can be allocated here, even if the provider signed an older query.
  async consentReference(
    attemptId: string,
    request: McpAuthorizationRequest,
    userId: string,
    sessionId: string,
    scopes: string[]
  ): Promise<string> {
    const attempt = await this.exact(attemptId)
    attempt.assertLive(McpAttemptStatus.CLAIMED)
    const data = attempt.toPrimitives()
    if (
      (!attempt.matchesRequest(request) &&
        !attempt.matchesRequest(request, true)) ||
      !data.consentedScopes ||
      !sameScopes(data.consentedScopes, scopes)
    ) {
      throw new McpAuthorizationError("MCP_INVALID_GRANT")
    }
    const identity = await this.identity.execute(userId)
    const reference = attempt.assertBinding(
      userId,
      identity.churchId,
      sessionId
    )
    const grant = await this.grants.one({ grantId: reference.grantId })
    if (
      !grant ||
      !grant.matches(reference) ||
      grant.toPrimitives().status !== McpGrantStatus.PENDING
    ) {
      throw new McpAuthorizationError("MCP_INVALID_GRANT")
    }
    return reference.grantId
  }

  // The caller verifies the provider's persisted consent and successful code
  // response BEFORE this method. The provider code is not yet delivered.
  async complete(
    attemptId: string,
    reference: McpAttemptBinding,
    scopes: string[]
  ): Promise<void> {
    const attempt = await this.exact(attemptId)
    attempt.assertLive(McpAttemptStatus.CLAIMED)
    const binding = attempt.assertBinding(
      reference.userId,
      reference.churchId,
      reference.sessionId
    )
    const data = attempt.toPrimitives()
    if (
      binding.grantId !== reference.grantId ||
      binding.clientId !== reference.clientId ||
      !data.consentedScopes ||
      !sameScopes(data.consentedScopes, scopes)
    ) {
      throw new McpAuthorizationError("MCP_INVALID_GRANT")
    }
    const activate = new ActivateMcpGrant(
      {
        one: (filter) => this.grants.one(filter),
        activate: async (grant) => {
          attempt.complete()
          return this.attempts.complete(attempt, grant)
        },
      },
      this.identity
    )
    await activate.execute({ ...reference, consentedScopes: scopes })
  }

  // Cancellation/expiry cannot reopen an attempt. The transition includes the
  // exact grant in one transaction, so terminal TTL cannot orphan a pending grant.
  async cancel(attemptId: string): Promise<void> {
    const attempt = await this.exact(attemptId)
    const data = attempt.toPrimitives()
    if (
      [McpAttemptStatus.COMPLETED, McpAttemptStatus.CANCELLED].includes(
        data.status
      )
    )
      return
    const grant = data.binding
      ? await this.grants.one({ grantId: data.binding.grantId })
      : null
    if (data.binding && (!grant || !grant.matches(data.binding)))
      throw new McpAuthorizationError("MCP_INVALID_GRANT")
    attempt.cancel()
    grant?.revoke()
    await this.attempts.cancel(attempt, data.status, grant)
  }

  // A withheld code is never replayed, even after an uncertain commit. If the
  // attempt actually completed, revoke precisely its committed generation.
  async discardWithheldCode(
    attemptId: string,
    reference: McpAttemptBinding
  ): Promise<void> {
    const attempt = await this.exact(attemptId)
    const binding = attempt.assertBinding(
      reference.userId,
      reference.churchId,
      reference.sessionId
    )
    if (
      binding.grantId !== reference.grantId ||
      binding.clientId !== reference.clientId
    )
      throw new McpAuthorizationError("MCP_INVALID_GRANT")
    await new RevokeMcpGrant(this.grants).execute(binding)
    await this.cancel(attemptId)
  }

  async disconnect(userId: string, grantId: string): Promise<void> {
    const grant = await this.grants.one({ grantId })
    const data = grant?.toPrimitives()
    if (!data || data.userId !== userId)
      throw new McpAuthorizationError("MCP_INVALID_GRANT")
    await new RevokeMcpGrant(this.grants).execute(data)
  }

  async requireActive(
    grantId: string,
    userId: string,
    clientId: string,
    scopes: string[]
  ): Promise<McpGrantPrimitives> {
    const grant = await this.grants.one({ grantId })
    const data = grant?.toPrimitives()
    if (
      !grant ||
      !data ||
      data.userId !== userId ||
      data.clientId !== clientId ||
      !grant.isActive() ||
      !grant.hasScopes(scopes)
    ) {
      throw new McpAuthorizationError("MCP_INVALID_GRANT")
    }
    const identity = await this.identity.execute(userId)
    if (identity.churchId !== data.churchId)
      throw new McpAuthorizationError("MCP_IDENTITY_NOT_ALLOWED")
    const current = await this.grants.one({ grantId })
    if (
      !current ||
      !current.matches(data) ||
      !current.isActive() ||
      !current.hasScopes(scopes)
    ) {
      throw new McpAuthorizationError("MCP_INVALID_GRANT")
    }
    return data
  }

  async requireActiveReference(
    grantId: string,
    userId: string,
    scopes: string[]
  ): Promise<McpGrantPrimitives> {
    const grant = await this.grants.one({ grantId })
    if (!grant) throw new McpAuthorizationError("MCP_INVALID_GRANT")
    return this.requireActive(
      grantId,
      userId,
      grant.toPrimitives().clientId,
      scopes
    )
  }

  private async exact(attemptId: string): Promise<McpAuthorizationAttempt> {
    const attempt = await this.attempts.one({ attemptId })
    if (!attempt) throw new McpAuthorizationError("MCP_INVALID_GRANT")
    return attempt
  }

  private async expireAbandoned(
    userId: string,
    churchId: string,
    clientId: string
  ): Promise<void> {
    const filters = [
      new Map<string, FilterInputValue>([
        ["field", "binding.userId"],
        ["operator", Operator.EQUAL],
        ["value", userId],
      ]),
      new Map<string, FilterInputValue>([
        ["field", "binding.churchId"],
        ["operator", Operator.EQUAL],
        ["value", churchId],
      ]),
      new Map<string, FilterInputValue>([
        ["field", "clientId"],
        ["operator", Operator.EQUAL],
        ["value", clientId],
      ]),
      new Map<string, FilterInputValue>([
        ["field", "status"],
        ["operator", Operator.IN],
        ["value", [McpAttemptStatus.BOUND, McpAttemptStatus.CLAIMED]],
      ]),
      new Map<string, FilterInputValue>([
        ["field", "expiresAt"],
        ["operator", Operator.LTE],
        ["value", new Date()],
      ]),
    ]
    const criteria = new Criteria(
      Filters.fromValues(filters),
      Order.fromValues("expiresAt", OrderTypes.DESC),
      10,
      1
    )
    const expired = await this.attempts.list(criteria)
    for (const candidate of expired.results) {
      const data = candidate.toPrimitives()
      const current = await this.exact(data.attemptId)
      const verified = current.toPrimitives()
      if (
        verified.expiresAt.getTime() <= Date.now() &&
        [McpAttemptStatus.BOUND, McpAttemptStatus.CLAIMED].includes(
          verified.status
        )
      ) {
        await this.cancel(verified.attemptId)
      }
    }
  }
}
