import { UpdateScheduleEvent } from "@/Schedule/application/UpdateScheduleEvent"
import { ScheduleEvent } from "@/Schedule/domain/ScheduleEvent"
import {
  ScheduleEventType,
  ScheduleEventVisibility,
} from "@/Schedule/domain/enums/ScheduleEventType"
import { InvalidScheduleEvent } from "@/Schedule/domain/exceptions/InvalidScheduleEvent.exception"
import { ScheduleEventNotFound } from "@/Schedule/domain/exceptions/ScheduleEventNotFoundException"
import type { IScheduleEventRepository } from "@/Schedule/domain/interfaces/ScheduleEventRepository.interface"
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

const buildEvent = () =>
  ScheduleEvent.create({
    churchId: "church-1",
    type: ScheduleEventType.SUNDAY_SERVICE,
    title: "Culto original",
    startsAt: "2026-12-13T14:00:00.000Z",
    endsAt: "2026-12-13T16:00:00.000Z",
    timezone: "America/Sao_Paulo",
    location: { name: "Templo Principal" },
    director: { name: "Pr. Original" },
    teams: [],
    visibility: ScheduleEventVisibility.PUBLIC,
    createdByUserId: "user-1",
  })

const buildRequest = (event: ScheduleEvent) => ({
  churchId: "church-1",
  scheduleId: event.getScheduleId(),
  type: ScheduleEventType.BIBLE_STUDY,
  title: "Estudio bíblico",
  startsAt: "2026-12-14T23:00:00.000Z",
  endsAt: "2026-12-15T01:00:00.000Z",
  timezone: "America/Sao_Paulo",
  location: { name: "Salón secundario" },
  director: { memberId: "member-1", name: "Nombre del cliente" },
  preacher: { memberId: "member-2", name: "Nombre del cliente" },
  teams: [
    {
      departmentId: "dept-1",
      departmentName: "Nombre del cliente",
      participants: [
        { memberId: "member-1", name: "Nombre del cliente", role: "Voz" },
        { name: "Invitado", role: "Guitarra" },
      ],
    },
  ],
  visibility: ScheduleEventVisibility.INTERNAL_LEADERS,
  currentUserId: "user-2",
})

describe("UpdateScheduleEvent", () => {
  const scheduleRepository = {
    upsert: jest.fn(),
    one: jest.fn(),
    list: jest.fn(),
    many: jest.fn(),
    delete: jest.fn(),
  } as unknown as jest.Mocked<IScheduleEventRepository>

  const memberRepository = {
    list: jest.fn(),
  } as unknown as jest.Mocked<IMemberRepository>

  const departmentRepository = {
    list: jest.fn(),
  } as unknown as jest.Mocked<IChurchDepartmentRepository>

  beforeEach(() => {
    jest.clearAllMocks()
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

  it("updates the event and resolves assignments from catalogs", async () => {
    const event = buildEvent()
    scheduleRepository.one.mockResolvedValue(event)

    const useCase = new UpdateScheduleEvent(
      scheduleRepository,
      memberRepository,
      departmentRepository
    )

    const updated = await useCase.execute(buildRequest(event) as any)

    expect(scheduleRepository.one).toHaveBeenCalledWith({
      churchId: "church-1",
      scheduleId: event.getScheduleId(),
    })
    expect(updated.getTitle()).toBe("Estudio bíblico")
    expect(updated.getDirector()).toEqual({
      memberId: "member-1",
      name: "Carlos Mendoza",
    })
    expect(updated.getTeams()[0]).toEqual({
      departmentId: "dept-1",
      departmentName: "Alabanza",
      participants: [
        {
          memberId: "member-1",
          name: "Carlos Mendoza",
          role: "Voz",
          confirmed: false,
        },
        { name: "Invitado", role: "Guitarra", confirmed: false },
      ],
    })
    expect(scheduleRepository.upsert).toHaveBeenCalledWith(event)
  })

  it("throws when the event does not exist", async () => {
    scheduleRepository.one.mockResolvedValue(null)

    const useCase = new UpdateScheduleEvent(
      scheduleRepository,
      memberRepository,
      departmentRepository
    )

    await expect(
      useCase.execute(buildRequest(buildEvent()) as any)
    ).rejects.toBeInstanceOf(ScheduleEventNotFound)
  })

  it("rejects invalid member and department assignments", async () => {
    const event = buildEvent()
    scheduleRepository.one.mockResolvedValue(event)
    memberRepository.list.mockResolvedValue({
      count: 0,
      nextPag: null,
      results: [],
    } as any)

    const useCase = new UpdateScheduleEvent(
      scheduleRepository,
      memberRepository,
      departmentRepository
    )

    await expect(
      useCase.execute(buildRequest(event) as any)
    ).rejects.toBeInstanceOf(InvalidScheduleEvent)
  })
})
