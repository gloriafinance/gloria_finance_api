import type {
  McpGrantPrimitives,
  McpGrantReference,
} from "../../domain/McpGrant"
import type { IMcpGrantRepository } from "../../domain/interfaces/McpGrantRepository.interface"
import { McpAuthorizationError } from "../../domain/exceptions/McpAuthorizationError"
import type { ResolveMcpIdentity } from "./ResolveMcpIdentity"

// Internal, trusted input only: the provider integration must verify the
// consent and correlate it with this exact generation before invoking it.
export type VerifiedMcpConsent = McpGrantReference & {
  consentedScopes: string[]
}

export class ActivateMcpGrant {
  constructor(
    private readonly grants: Pick<IMcpGrantRepository, "one" | "activate">,
    private readonly identity: ResolveMcpIdentity
  ) {}

  async execute(consent: VerifiedMcpConsent): Promise<McpGrantPrimitives> {
    const grant = await this.grants.one({ grantId: consent.grantId })
    if (!grant || !grant.matches(consent)) {
      throw new McpAuthorizationError("MCP_INVALID_GRANT")
    }
    const identity = await this.identity.execute(consent.userId)
    if (identity.churchId !== consent.churchId) {
      throw new McpAuthorizationError("MCP_IDENTITY_NOT_ALLOWED")
    }
    grant.activate(consent.consentedScopes)
    if (!(await this.grants.activate(grant))) {
      throw new McpAuthorizationError("MCP_GRANT_INVALID_STATE")
    }
    return grant.toPrimitives()
  }
}
