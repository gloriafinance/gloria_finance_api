import type { MakeLogin } from "../MakeLogin"
import type { McpIdentity, ResolveMcpIdentity } from "./ResolveMcpIdentity"

export type McpLoginRequest = {
  email: string
  password: string
}

export class AuthenticateMcpUser {
  constructor(
    private readonly login: Pick<MakeLogin, "execute">,
    private readonly identity: ResolveMcpIdentity
  ) {}

  async execute(request: McpLoginRequest): Promise<McpIdentity> {
    const user = await this.login.execute(request.email, request.password)
    return this.identity.execute(user.getUserId())
  }
}
