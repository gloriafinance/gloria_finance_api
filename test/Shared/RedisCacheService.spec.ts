const mockRedisSet = jest.fn()

jest.mock("ioredis", () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    status: "ready",
    set: mockRedisSet,
    on: jest.fn(),
  })),
}))

import { RedisCacheService } from "@/Shared/infrastructure/services/RedisCache.service"

describe("RedisCacheService", () => {
  beforeEach(() => {
    mockRedisSet.mockReset()
  })

  it("reports a failed Redis write instead of claiming it was stored", async () => {
    mockRedisSet.mockRejectedValueOnce(new Error("Redis write failed"))

    const stored = await RedisCacheService.getInstance().set(
      "telegram:link:token",
      { token: "token" },
      300
    )

    expect(stored).toBe(false)
  })
})
