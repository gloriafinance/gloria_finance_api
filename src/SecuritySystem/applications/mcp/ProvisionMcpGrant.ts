import { McpGrant, type McpGrantPrimitives } from "../../domain/McpGrant"
import type { IMcpGrantRepository } from "../../domain/interfaces/McpGrantRepository.interface"
import type { ResolveMcpIdentity } from "./ResolveMcpIdentity"

export type ProvisionMcpGrantRequest = {
  userId: string
  clientId: string
  requestedScopes: string[]
}

export class ProvisionMcpGrant {
  constructor(
    private readonly grants: Pick<IMcpGrantRepository, "provision">,
    private readonly identity: ResolveMcpIdentity
  ) {}

  async execute(
    request: ProvisionMcpGrantRequest
  ): Promise<McpGrantPrimitives> {
    // userId is authenticated by the trusted authorization-server integration.
    const identity = await this.identity.execute(request.userId)
    const grant = McpGrant.create(
      {
        userId: identity.userId,
        churchId: identity.churchId,
        clientId: request.clientId,
      },
      request.requestedScopes
    )
    await this.grants.provision(grant)
    return grant.toPrimitives()
  }
}
