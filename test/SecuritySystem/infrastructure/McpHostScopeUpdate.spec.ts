import { describe, expect, it, spyOn } from "bun:test"
import { memoryAdapter } from "better-auth/adapters/memory"
import type { MemoryDB } from "better-auth/adapters/memory"
import { McpOAuthProvider } from "@/SecuritySystem/infrastructure/oauth/McpOAuthProvider"
import { McpOAuthStorage } from "@/SecuritySystem/infrastructure/oauth/McpOAuthStorage"
import { mcpClientScopeUpdateSchema } from "@/SecuritySystem/infrastructure/oauth/McpOAuthConfig"
import { McpAuthorizationError } from "@/SecuritySystem/domain/exceptions/McpAuthorizationError"

const existingScopes = ["context:read", "offline_access"]
const extra = "mcp:income:record"
const config = {
  mongoUri: "mongodb://127.0.0.1:1/synthetic",
  issuer: "https://gloria.example.test/oauth",
  resource: "https://gloria.example.test/mcp",
  loginPage: "https://gloria.example.test/login",
  consentPage: "https://gloria.example.test/consent",
  secret: "synthetic-secret-at-least-32-characters-long",
  scopes: [...existingScopes, extra],
  operatorUserIds: ["synthetic-operator"],
}
const host = {
  kind: "host" as const,
  name: "Synthetic host",
  redirectUris: ["https://host.example.test/callback"],
  applicationType: "web" as const,
  authMethod: "client_secret_post" as const,
  scopes: existingScopes,
}
describe("private host scope extension", () => {
  it("strictly accepts only the client ID and approved additions", () => {
    const request = {
      kind: "host-scope-update",
      clientId: "existing",
      addScopes: [extra],
    }
    expect(mcpClientScopeUpdateSchema.safeParse(request).success).toBe(true)
    for (const invalid of [
      { ...request, clientId: " existing" },
      { ...request, addScopes: [extra, extra] },
      { ...request, addScopes: [] },
      { ...request, addScopes: ["scope another"] },
      { ...request, redirectUris: ["https://other.example.test"] },
      { ...request, clientSecret: "replacement" },
      { ...request, kind: "resource-verifier" },
    ])
      expect(mcpClientScopeUpdateSchema.safeParse(invalid).success).toBe(false)
  })
  it("uses the actual Better Auth admin API with a memory adapter, preserves confidential host and rejects unauthorized updates", async () => {
    // No network or real secrets. Use the supported memory adapter to exercise
    // the same provider implementation's credential, session and operator APIs.
    const db: MemoryDB = {
      user: [],
      session: [],
      account: [],
      verification: [],
      oauthClient: [],
      oauthResource: [],
      oauthClientResource: [],
      oauthAccessToken: [],
      oauthRefreshToken: [],
      oauthConsent: [],
    }
    const storage = spyOn(McpOAuthStorage, "open").mockResolvedValue({
      adapter: () => memoryAdapter(db),
      close: async () => {},
    } as never)
    let revoked = false
    const operatorId = config.operatorUserIds[0]!
    const deps = {
      authentication: {
        execute: async ({ email }: { email: string }) => ({
          userId: email.startsWith("operator")
            ? operatorId
            : "synthetic-ordinary",
        }),
      },
      identity: {
        execute: async (userId: string) => {
          if (revoked)
            throw new McpAuthorizationError("MCP_IDENTITY_NOT_ALLOWED")
          return { userId, churchId: "synthetic-church", name: "Synthetic" }
        },
      },
      lifecycle: {},
      findChurch: {},
      listConnections: {},
    } as never
    let provider: McpOAuthProvider | undefined
    try {
      provider = await McpOAuthProvider.open(config, deps, {} as never)
      const session = async (email: string) => {
        const result = await provider!.login({
          email,
          password: "synthetic-password",
        })
        expect(result.status).toBe(200)
        return new Headers({
          cookie: result.headers
            .getSetCookie()
            .map((v) => v.split(";")[0])
            .join("; "),
        })
      }
      const operator = await session("operator@example.test")
      const ordinary = await session("ordinary@example.test")
      const registered = await provider.preregister(operator, host)
      const verifier = await provider.preregister(operator, {
        kind: "resource-verifier",
        name: "Verifier",
        redirectUri: "https://resource.example.test/callback",
      })
      const before = structuredClone(
        db.oauthClient!.find((item) => item.clientId === registered.clientId)
      )
      const link = structuredClone(db.oauthClientResource)
      const request = {
        kind: "host-scope-update" as const,
        clientId: registered.clientId,
        addScopes: [extra],
      }
      await expect(
        provider.extendHostScopes(ordinary, request)
      ).rejects.toThrow()
      await expect(
        provider.extendHostScopes(new Headers(), request)
      ).rejects.toThrow()
      await expect(
        provider.extendHostScopes(operator, {
          ...request,
          clientId: verifier.clientId,
        })
      ).rejects.toThrow()
      await expect(
        provider.extendHostScopes(operator, {
          ...request,
          addScopes: ["unconfigured"],
        })
      ).rejects.toThrow()
      revoked = true
      await expect(
        provider.extendHostScopes(operator, request)
      ).rejects.toThrow()
      revoked = false
      expect(
        db.oauthClient!.find((item) => item.clientId === registered.clientId)
      ).toEqual(before)
      const result = await provider.extendHostScopes(operator, request)
      expect(result).toEqual({
        kind: "host-scope-update",
        clientId: registered.clientId,
        scopes: [...existingScopes, extra],
      })
      expect(await provider.extendHostScopes(operator, request)).toEqual(result)
      const after = db.oauthClient!.find(
        (item) => item.clientId === registered.clientId
      )
      expect(after).toMatchObject({
        clientId: before.clientId,
        clientSecret: before.clientSecret,
        redirectUris: before.redirectUris,
        tokenEndpointAuthMethod: before.tokenEndpointAuthMethod,
        requirePKCE: true,
        skipConsent: false,
        scopes: [...existingScopes, extra],
      })
      expect(db.oauthClient).toHaveLength(2)
      expect(db.oauthClientResource).toEqual(link)
      expect(db.oauthConsent).toEqual([])
      expect(db.oauthAccessToken).toEqual([])
      expect(db.oauthRefreshToken).toEqual([])
      expect(
        await provider.handle(
          new Request(config.issuer + "/admin/oauth2/update-client", {
            method: "PATCH",
            headers: operator,
          })
        )
      ).toMatchObject({ status: 404 })
    } finally {
      await provider?.close()
      storage.mockRestore()
    }
  })
})
