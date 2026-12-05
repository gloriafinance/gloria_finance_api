import { CreateScheduleEvent } from "@/Schedule/application/CreateScheduleEvent"
import {
  ScheduleEventType,
  ScheduleEventVisibility,
} from "@/Schedule/domain/enums/ScheduleEventType"
import { InvalidScheduleEvent } from "@/Schedule/domain/exceptions/InvalidScheduleEvent.exception"
import type { IScheduleEventRepository } from "@/Schedule/domain/interfaces/ScheduleEventRepository.interface"
import type { IChurchRepository } from "@/Church/domain/interfaces/ChurchRepository.interface"
import type { IMemberRepository } from "@/Church/domain/interfaces/MemberRepository.interface"
import type { IChurchDepartmentRepository } from "@/Church/domain/interfaces/ChurchDepartmentRepository.interface"

const buildMember = (memberId: string, name: string) =>
  ({
    getMemberId: () => memberId,
    getName: () => name,
  }) as any

const buildDepartment = (departmentId: string, name: string) =>
  ({
    getDepartmentId: () => departmentId,
    getName: () => name,
  }) as any

const buildRequest = (overrides: Record<string, any> = {}) => ({
  churchId: "church-1",
  type: ScheduleEventType.SUNDAY_SERVICE,
  title: "Culto de Adoración",
  startsAt: "2026-12-13T14:00:00.000Z",
  endsAt: "2026-12-13T16:00:00.000Z",
  timezone: "America/Sao_Paulo",
  location: { name: "Templo Principal" },
  director: { memberId: "member-1", name: "Nombre del cliente" },
  preacher: { memberId: "member-2", name: "Nombre del cliente" },
  teams: [
    {
      departmentId: "dept-1",
      departmentName: "Nombre del cliente",
      participants: [
        { memberId: "member-1", name: "Nombre del cliente", role: "Voz" },
        { name: "Invitado Especial", role: "Guitarra" },
      ],
    },
  ],
  visibility: ScheduleEventVisibility.PUBLIC,
  currentUserId: "user-1",
  ...overrides,
})

describe("CreateScheduleEvent", () => {
  const scheduleRepository = {
    upsert: jest.fn(),
    one: jest.fn(),
    list: jest.fn(),
    many: jest.fn(),
    delete: jest.fn(),
  } as unknown as jest.Mocked<IScheduleEventRepository>

  const churchRepository = {
    one: jest.fn(),
  } as unknown as jest.Mocked<IChurchRepository>

  const memberRepository = {
    list: jest.fn(),
  } as unknown as jest.Mocked<IMemberRepository>

  const departmentRepository = {
    list: jest.fn(),
  } as unknown as jest.Mocked<IChurchDepartmentRepository>

  beforeEach(() => {
    jest.clearAllMocks()
    churchRepository.one.mockResolvedValue({} as any)
    scheduleRepository.upsert.mockResolvedValue(undefined)
    memberRepository.list.mockResolvedValue({
      count: 2,
      nextPag: null,
      results: [
        buildMember("member-1", "Carlos Mendoza"),
        buildMember("member-2", "Pedro Pérez"),
      ],
    } as any)
    departmentRepository.list.mockResolvedValue({
      count: 1,
      nextPag: null,
      results: [buildDepartment("dept-1", "Alabanza")],
    } as any)
  })

  it("resolves director, preacher and participants from church catalogs", async () => {
    const useCase = new CreateScheduleEvent(
      scheduleRepository,
      churchRepository,
      memberRepository,
      departmentRepository
    )

    const event = await useCase.execute(buildRequest() as any)

    expect(event.getDirector()).toEqual({
      memberId: "member-1",
      name: "Carlos Mendoza",
    })
    expect(event.getPreacher()).toEqual({
      memberId: "member-2",
      name: "Pedro Pérez",
    })
    expect(event.getTeams()).toEqual([
      {
        departmentId: "dept-1",
        departmentName: "Alabanza",
        participants: [
          {
            memberId: "member-1",
            name: "Carlos Mendoza",
            role: "Voz",
            confirmed: false,
          },
          {
            name: "Invitado Especial",
            role: "Guitarra",
            confirmed: false,
          },
        ],
      },
    ])
    expect(scheduleRepository.upsert).toHaveBeenCalledWith(event)
  })

  it("keeps guests without memberId using their free-text name", async () => {
    const useCase = new CreateScheduleEvent(
      scheduleRepository,
      churchRepository,
      memberRepository,
      departmentRepository
    )

    const event = await useCase.execute(
      buildRequest({
        director: { name: "Pr. Invitado" },
        preacher: { name: "Predicador Invitado" },
        teams: [
          {
            departmentId: "dept-1",
            departmentName: "Alabanza",
            participants: [{ name: "Hermano Invitado", role: "Voz" }],
          },
        ],
      }) as any
    )

    expect(event.getDirector()).toEqual({ name: "Pr. Invitado" })
    expect(event.getPreacher()).toEqual({ name: "Predicador Invitado" })
    expect(event.getTeams()[0]?.participants[0]?.name).toBe("Hermano Invitado")
  })

  it("rejects a team without participants as a domain error", async () => {
    const useCase = new CreateScheduleEvent(
      scheduleRepository,
      churchRepository,
      memberRepository,
      departmentRepository
    )

    await expect(
      useCase.execute(
        buildRequest({
          teams: [{ departmentId: "dept-1", departmentName: "Alabanza" }],
        }) as any
      )
    ).rejects.toBeInstanceOf(InvalidScheduleEvent)
  })

  it("rejects a non-boolean participant confirmation", async () => {
    const useCase = new CreateScheduleEvent(
      scheduleRepository,
      churchRepository,
      memberRepository,
      departmentRepository
    )

    await expect(
      useCase.execute(
        buildRequest({
          teams: [
            {
              departmentId: "dept-1",
              departmentName: "Alabanza",
              participants: [{ name: "Carlos", confirmed: "true" }],
            },
          ],
        }) as any
      )
    ).rejects.toBeInstanceOf(InvalidScheduleEvent)
  })

  it("rejects a member that is not approved in the church", async () => {
    memberRepository.list.mockResolvedValue({
      count: 1,
      nextPag: null,
      results: [buildMember("member-2", "Pedro Pérez")],
    } as any)

    const useCase = new CreateScheduleEvent(
      scheduleRepository,
      churchRepository,
      memberRepository,
      departmentRepository
    )

    await expect(useCase.execute(buildRequest() as any)).rejects.toBeInstanceOf(
      InvalidScheduleEvent
    )
  })

  it("rejects a department that is not active in the church", async () => {
    departmentRepository.list.mockResolvedValue({
      count: 0,
      nextPag: null,
      results: [],
    } as any)

    const useCase = new CreateScheduleEvent(
      scheduleRepository,
      churchRepository,
      memberRepository,
      departmentRepository
    )

    await expect(useCase.execute(buildRequest() as any)).rejects.toBeInstanceOf(
      InvalidScheduleEvent
    )
  })
})
