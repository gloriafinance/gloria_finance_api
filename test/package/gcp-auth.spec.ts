import { describe, expect, it, jest } from "bun:test"
import { GCPAuthService } from "@/package/gcp/infrastructure/GCPAuth.service"

const buildCache = () => {
  const values = new Map<string, string>()
  return {
    values,
    get: jest.fn(async (key: string) => values.get(key) ?? null),
    set: jest.fn(async (key: string, value: string, _ttlSeconds: number) => {
      values.set(key, value)
      return true
    }),
    invalidate: jest.fn(async () => undefined),
    invalidateByPrefix: jest.fn(),
  }
}

const buildAuth = (token = "id-token") => ({
  getIdTokenClient: jest.fn(async () => ({
    idTokenProvider: { fetchIdToken: jest.fn(async () => token) },
  })),
})

type AuthDependency = ConstructorParameters<typeof GCPAuthService>[1]
type CacheDependency = ConstructorParameters<typeof GCPAuthService>[2]

describe("GCPAuthService", () => {
  it("fetches an identity token and caches it for 50 minutes", async () => {
    const auth = buildAuth()
    const cache = buildCache()
    const service = new GCPAuthService(
      "https://assistance.test",
      auth as unknown as AuthDependency,
      cache as unknown as CacheDependency
    )

    await expect(service.getToken()).resolves.toBe("id-token")
    expect(auth.getIdTokenClient).toHaveBeenCalledWith(
      "https://assistance.test"
    )
    expect(cache.set).toHaveBeenCalledWith(
      "gcp:id-token:https://assistance.test",
      "id-token",
      3000
    )
  })

  it("reuses the cached token without requesting another one", async () => {
    const auth = buildAuth()
    const cache = buildCache()
    cache.values.set("gcp:id-token:https://assistance.test", "cached-token")
    const service = new GCPAuthService(
      "https://assistance.test",
      auth as unknown as AuthDependency,
      cache as unknown as CacheDependency
    )

    await expect(service.getToken()).resolves.toBe("cached-token")
    expect(auth.getIdTokenClient).not.toHaveBeenCalled()
    expect(cache.set).not.toHaveBeenCalled()
  })

  it("keeps one instance per audience", () => {
    expect(GCPAuthService.getInstance("https://a.test")).toBe(
      GCPAuthService.getInstance("https://a.test")
    )
    expect(GCPAuthService.getInstance("https://a.test")).not.toBe(
      GCPAuthService.getInstance("https://b.test")
    )
  })
})
