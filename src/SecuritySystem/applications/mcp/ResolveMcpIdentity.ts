import type { IChurchRepository } from "@/Church/domain/interfaces/ChurchRepository.interface"
import { ChurchStatus } from "@/Church/domain/enums/ChurchStatus.enum"
import type { IUserRepository } from "../../domain/interfaces/UserRepository.interface"
import { McpAuthorizationError } from "../../domain/exceptions/McpAuthorizationError"

export type McpIdentity = {
  userId: string
  churchId: string
}

export class ResolveMcpIdentity {
  constructor(
    private readonly users: Pick<IUserRepository, "findByUserId">,
    private readonly churches: Pick<IChurchRepository, "findById">
  ) {}

  async execute(userId: string): Promise<McpIdentity> {
    const user = await this.users.findByUserId(userId)
    if (!user || user.isActive !== true || user.getUserId() !== userId) {
      throw new McpAuthorizationError("MCP_IDENTITY_NOT_ALLOWED")
    }

    const churchId = user.getChurchId()
    if (!churchId) {
      throw new McpAuthorizationError("MCP_IDENTITY_NOT_ALLOWED")
    }
    const church = await this.churches.findById(churchId)
    if (
      !church ||
      church.getChurchId() !== churchId ||
      church.getStatus() !== ChurchStatus.ACTIVE
    ) {
      throw new McpAuthorizationError("MCP_IDENTITY_NOT_ALLOWED")
    }
    return { userId, churchId }
  }
}
