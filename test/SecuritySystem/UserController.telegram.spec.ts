const makeLoginExecuteMock = jest.fn()
const findChurchExecuteMock = jest.fn()
const findMemberExecuteMock = jest.fn()
const findAssignmentByUserMock = jest.fn()

jest.mock("@/SecuritySystem/applications", () => ({
  AcceptPolicies: jest.fn(),
  ChangePassword: jest.fn(),
  CreateOrUpdateUser: jest.fn(),
  MakeLogin: jest.fn().mockImplementation(() => ({
    execute: makeLoginExecuteMock,
  })),
  MakeSocialLogin: jest.fn(),
}))

jest.mock("@/Church/applications", () => ({
  FindChurchById: jest.fn().mockImplementation(() => ({
    execute: findChurchExecuteMock,
  })),
  FindMemberById: jest.fn().mockImplementation(() => ({
    execute: findMemberExecuteMock,
  })),
}))

jest.mock("@/Church/infrastructure", () => ({
  ChurchMongoRepository: { getInstance: jest.fn(() => ({})) },
  MemberMongoRepository: { getInstance: jest.fn(() => ({})) },
}))

jest.mock("@/SecuritySystem/infrastructure", () => ({
  AuthTokenAdapter: jest.fn().mockImplementation(() => ({
    createAccessToken: jest.fn(() => "access-jwt"),
    createRefreshToken: jest.fn(() => "refresh-jwt"),
  })),
  GoogleIdTokenAdapter: jest.fn(),
  MicrosoftIdTokenAdapter: jest.fn(),
  UserAssignmentMongoRepository: {
    getInstance: jest.fn(() => ({
      findByUser: findAssignmentByUserMock,
    })),
  },
  UserMongoRepository: { getInstance: jest.fn(() => ({})) },
}))

import { User } from "@/SecuritySystem/domain"
import { UserController } from "@/SecuritySystem/infrastructure/http/controllers/User.controller"
import { HttpStatus } from "@/Shared/domain"

describe("UserController - isTelegramBotConnected login response", () => {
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
    findChurchExecuteMock.mockResolvedValue({
      getChurchId: () => "church-1",
      getName: () => "Iglesia Central",
      getLang: () => "es-VE",
      getCountry: () => "VE",
      getSymbolFormatMoney: () => "USD",
      isAsaasConnected: () => false,
    })
    findMemberExecuteMock.mockResolvedValue({
      getChurch: () => ({ churchId: "church-1", name: "Iglesia Central" }),
      getSettings: () => ({ lang: "es-VE" }),
    })
    findAssignmentByUserMock.mockResolvedValue({
      getRoles: () => ["admin"],
    })
  })

  it("returns isTelegramBotConnected: false as fallback when user is not linked", async () => {
    makeLoginExecuteMock.mockResolvedValue(
      User.fromPrimitives({
        id: "db-1",
        userId: "user-1",
        churchId: "church-1",
        memberId: "member-1",
        email: "admin@church.org",
        name: "Pedro",
        password: "secret",
        isActive: true,
        isSuperUser: false,
        createdAt: new Date(),
      })
    )

    const controller = new UserController()
    const res = buildRes()

    await controller.login(
      { email: "admin@church.org", password: "pw" },
      res as any
    )

    expect(res.status).toHaveBeenCalledWith(HttpStatus.OK)
    const sent = res.send.mock.calls[0]?.[0]
    expect(sent.isTelegramBotConnected).toBe(false)
    expect(sent.telegramId).toBeUndefined()
    expect(sent.telegramChatId).toBeUndefined()
  })

  it("returns isTelegramBotConnected: true without exposing telegramId or telegramChatId", async () => {
    makeLoginExecuteMock.mockResolvedValue(
      User.fromPrimitives({
        id: "db-2",
        userId: "user-2",
        churchId: "church-1",
        memberId: "member-2",
        email: "linked@church.org",
        name: "Juan",
        password: "secret",
        isActive: true,
        isSuperUser: false,
        createdAt: new Date(),
        telegramId: "987654322",
        telegramChatId: "987654322",
        isTelegramBotConnected: true,
      })
    )

    const controller = new UserController()
    const res = buildRes()

    await controller.login(
      { email: "linked@church.org", password: "pw" },
      res as any
    )

    expect(res.status).toHaveBeenCalledWith(HttpStatus.OK)
    const sent = res.send.mock.calls[0]?.[0]
    expect(sent.isTelegramBotConnected).toBe(true)
    expect(sent.telegramId).toBeUndefined()
    expect(sent.telegramChatId).toBeUndefined()
  })
})
