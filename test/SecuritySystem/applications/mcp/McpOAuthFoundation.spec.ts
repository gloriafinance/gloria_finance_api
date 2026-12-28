import { describe, expect, it, mock } from "bun:test"
import { User } from "@/SecuritySystem/domain/User"
import { Church } from "@/Church/domain/Church"
import { ChurchStatus } from "@/Church/domain/enums/ChurchStatus.enum"
import { AuthenticateMcpUser } from "@/SecuritySystem/applications/mcp/AuthenticateMcpUser"
import { ResolveMcpIdentity } from "@/SecuritySystem/applications/mcp/ResolveMcpIdentity"
import {
  mcpClientRegistrationSchema,
  mcpOAuthConfigSchema,
} from "@/SecuritySystem/infrastructure/oauth/McpOAuthConfig"

const config = {
  mongoUri: "mongodb://127.0.0.1:27017/synthetic",
  issuer: "https://gloria.example.test/oauth",
  resource: "https://gloria.example.test/mcp",
  loginPage: "https://gloria.example.test/login",
  consentPage: "https://gloria.example.test/consent",
  secret: "synthetic-test-secret-not-production",
  scopes: ["context:read", "offline_access"],
  operatorUserIds: ["user-1"],
}

describe("MCP OAuth foundation contracts", () => {
  it("requires a complete explicit HTTPS configuration without silent coercion", () => {
    expect(mcpOAuthConfigSchema.safeParse(config).success).toBe(true)
    for (const invalid of [
      { issuer: "invalid" },
      { issuer: "http://gloria.example.test/oauth" },
      { issuer: "https://gloria.example.test/oauth/" },
      { resource: "https://gloria.example.test/mcp#fragment" },
      { loginPage: " https://gloria.example.test/login" },
      { secret: "short" },
      { operatorUserIds: [] },
      { operatorUserIds: [" "] },
      { scopes: ["context:read", "context:read"] },
      { scopes: ["context:read", "offline_access", "openid"] },
      { scopes: ["context:read\n", "offline_access"] },
    ]) {
      expect(
        mcpOAuthConfigSchema.safeParse({ ...config, ...invalid }).success
      ).toBe(false)
    }
    expect(
      mcpOAuthConfigSchema.safeParse({ ...config, enabled: true }).success
    ).toBe(false)
  })

  it("requires a real HTTPS verifier callback and rejects untrusted registration overrides", () => {
    const verifier = {
      kind: "resource-verifier",
      name: "Synthetic verifier",
      redirectUri: "https://resource.example.test/callback",
    }
    expect(mcpClientRegistrationSchema.safeParse(verifier).success).toBe(true)
    expect(
      mcpClientRegistrationSchema.safeParse({
        ...verifier,
        redirectUri: "http://resource.example.test/callback",
      }).success
    ).toBe(false)
    expect(
      mcpClientRegistrationSchema.safeParse({ ...verifier, authMethod: "none" })
        .success
    ).toBe(false)
    expect(
      mcpClientRegistrationSchema.safeParse({
        ...verifier,
        clientId: "client-controlled",
      }).success
    ).toBe(false)
    expect(
      mcpClientRegistrationSchema.safeParse({ ...verifier, skipConsent: true })
        .success
    ).toBe(false)
  })

  it("delegates credentials to existing login and derives tenant from current identity", async () => {
    const user = User.fromPrimitives({
      userId: "user-1",
      churchId: "church-1",
      name: "Synthetic actor",
      isActive: true,
    })
    const church = Church.fromPrimitives({
      churchId: "church-1",
      status: ChurchStatus.ACTIVE,
    })
    const login = { execute: mock(async () => user) }
    const users = { one: mock(async () => user) }
    const churches = { one: mock(async () => church) }
    const identity = new ResolveMcpIdentity(users, churches)
    const auth = new AuthenticateMcpUser(login, identity)
    expect(
      await auth.execute({
        email: "synthetic@example.test",
        password: "synthetic",
      })
    ).toEqual({
      userId: "user-1",
      churchId: "church-1",
      name: "Synthetic actor",
    })
    expect(login.execute).toHaveBeenCalledWith(
      "synthetic@example.test",
      "synthetic"
    )
    expect(users.one).toHaveBeenCalledWith({ userId: "user-1" })
    expect(churches.one).toHaveBeenCalledWith({ churchId: "church-1" })
    church.setStatus(ChurchStatus.DISABLED)
    await expect(
      auth.execute({ email: "synthetic@example.test", password: "synthetic" })
    ).rejects.toMatchObject({ name: "MCP_IDENTITY_NOT_ALLOWED" })
  })
})
