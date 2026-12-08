import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test"

const generateTokenExecuteMock = jest.fn()

jest.mock("@/Church/applications", () => ({
  DisconnectWhatsappIntegration: jest.fn(),
  SendWhatsappTextMessage: jest.fn(),
  SetWhatsappCredentials: jest.fn(),
}))

jest.mock("@/Church/infrastructure", () => ({
  ChurchMongoRepository: {
    getInstance: jest.fn(() => ({}) as any),
  },
}))

jest.mock("@/SecuritySystem/infrastructure", () => ({
  UserMongoRepository: {
    getInstance: jest.fn(() => ({}) as any),
  },
}))

jest.mock("@/Shared/infrastructure", () => ({
  PermissionMiddleware: jest.fn(),
  CacheProviderService: {
    getInstance: jest.fn(() => ({}) as any),
  },
}))

jest.mock("@/Shared/helpers/domainResponse", () => ({
  __esModule: true,
  default: jest.fn(),
}))

import { IntegrationsController } from "@/Church/infrastructure/http/controllers/Integrations.controller"
import { GenerateTelegramConnectToken } from "@/package/telegram"
import { HttpStatus } from "@/Shared/domain"
import domainResponse from "@/Shared/helpers/domainResponse"

describe("IntegrationsController - connectTelegram", () => {
  const buildRes = () => {
    const res = {
      status: jest.fn(),
      send: jest.fn(),
    }
    res.status.mockReturnValue(res)
    return res
  }

  beforeEach(() => {
    jest.clearAllMocks()
    // The controller instantiates the real use case; only its execution is
    // replaced so no repository or cache is touched.
    jest
      .spyOn(GenerateTelegramConnectToken.prototype, "execute")
      .mockImplementation(generateTokenExecuteMock)
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it("returns { token } for authenticated user and church", async () => {
    generateTokenExecuteMock.mockResolvedValue({ token: "a8f92b-uuid" })

    const controller = new IntegrationsController()
    const res = buildRes()

    await controller.connectTelegram(
      {
        auth: {
          userId: "user-1",
          churchId: "church-1",
        },
      } as any,
      res as any
    )

    expect(generateTokenExecuteMock).toHaveBeenCalledWith({
      userId: "user-1",
      churchId: "church-1",
      lang: "pt-BR",
    })
    expect(res.status).toHaveBeenCalledWith(HttpStatus.OK)
    expect(res.send).toHaveBeenCalledWith({ token: "a8f92b-uuid" })
  })

  it("delegates domain errors to domainResponse", async () => {
    const error = new Error("already connected")
    generateTokenExecuteMock.mockRejectedValue(error)

    const controller = new IntegrationsController()
    const res = buildRes()

    await controller.connectTelegram(
      {
        auth: {
          userId: "user-1",
          churchId: "church-1",
        },
      } as any,
      res as any
    )

    expect(domainResponse).toHaveBeenCalledWith(error, res)
  })
})
