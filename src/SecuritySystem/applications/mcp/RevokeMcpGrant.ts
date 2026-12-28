import type { McpGrantReference } from "../../domain/McpGrant"
import type { IMcpGrantRepository } from "../../domain/interfaces/McpGrantRepository.interface"
import { McpAuthorizationError } from "../../domain/exceptions/McpAuthorizationError"

export class RevokeMcpGrant {
  constructor(private readonly grants: IMcpGrantRepository) {}

  // The trusted caller authorizes disconnect; revocation is allowed even
  // when the user/church is inactive, and can never target a replacement.
  async execute(reference: McpGrantReference): Promise<void> {
    const grant = await this.grants.one({ grantId: reference.grantId })
    if (!grant || !grant.matches(reference)) {
      throw new McpAuthorizationError("MCP_INVALID_GRANT")
    }
    grant.revoke()
    await this.grants.revoke(grant)
  }
}
