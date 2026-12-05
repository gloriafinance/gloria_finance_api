import { ScheduleEvent } from "@/Schedule/domain/ScheduleEvent"
import {
  ScheduleEventStatus,
  ScheduleEventType,
  ScheduleEventVisibility,
} from "@/Schedule/domain/enums/ScheduleEventType"
import { InvalidScheduleEvent } from "@/Schedule/domain/exceptions/InvalidScheduleEvent.exception"

const baseParams = {
  churchId: "church-1",
  type: ScheduleEventType.SUNDAY_SERVICE,
  title: "Culto de Adoración",
  startsAt: "2026-12-13T11:00:00.000Z",
  endsAt: "2026-12-13T13:00:00.000Z",
  timezone: "America/Sao_Paulo",
  location: { name: "Templo Principal" },
  director: { memberId: "member-1", name: "Pr. Juan" },
  preacher: { memberId: "member-2", name: "Pr. Pedro" },
  teams: [],
  visibility: ScheduleEventVisibility.PUBLIC,
  createdByUserId: "user-1",
}

describe("ScheduleEvent", () => {
  it("creates a draft event with no teams", () => {
    const event = ScheduleEvent.create(baseParams)

    expect(event.getScheduleId()).toMatch(/^urn:schedule:/)
    expect(event.getStatus()).toBe(ScheduleEventStatus.DRAFT)
    expect(event.getTeams()).toEqual([])
    expect(event.getStartsAt().toISOString()).toBe(baseParams.startsAt)
    expect(event.getEndsAt().toISOString()).toBe(baseParams.endsAt)
  })

  it("rejects an end date before the start date", () => {
    expect(() =>
      ScheduleEvent.create({
        ...baseParams,
        endsAt: "2026-12-13T10:00:00.000Z",
      })
    ).toThrow(InvalidScheduleEvent)
  })

  it("rejects duplicated departments and participants", () => {
    const team = {
      departmentId: "dept-1",
      departmentName: "Alabanza",
      participants: [{ memberId: "member-3", name: "Carlos", role: "Voz" }],
    }

    expect(() =>
      ScheduleEvent.create({
        ...baseParams,
        teams: [team, team],
      })
    ).toThrow(InvalidScheduleEvent)

    expect(() =>
      ScheduleEvent.create({
        ...baseParams,
        teams: [
          {
            ...team,
            participants: [
              { memberId: "member-3", name: "Carlos", role: "Voz" },
              { memberId: "member-3", name: "Carlos", role: "Guitarra" },
            ],
          },
        ],
      })
    ).toThrow(InvalidScheduleEvent)
  })

  it("rejects a team without participants", () => {
    expect(() =>
      ScheduleEvent.create({
        ...baseParams,
        teams: [{ departmentId: "dept-1", departmentName: "Alabanza" } as any],
      })
    ).toThrow(InvalidScheduleEvent)
  })

  it("rejects a participant without a name", () => {
    expect(() =>
      ScheduleEvent.create({
        ...baseParams,
        teams: [
          {
            departmentId: "dept-1",
            departmentName: "Alabanza",
            participants: [{ role: "Voz" } as any],
          },
        ],
      })
    ).toThrow(InvalidScheduleEvent)
  })

  it("rejects a non-boolean confirmed field", () => {
    expect(() =>
      ScheduleEvent.create({
        ...baseParams,
        teams: [
          {
            departmentId: "dept-1",
            departmentName: "Alabanza",
            participants: [{ name: "Carlos", confirmed: "true" as any }],
          },
        ],
      })
    ).toThrow(InvalidScheduleEvent)
  })

  it("enforces status transitions", () => {
    const event = ScheduleEvent.create(baseParams)

    event.changeStatus(ScheduleEventStatus.PUBLISHED)
    expect(event.getStatus()).toBe(ScheduleEventStatus.PUBLISHED)

    event.changeStatus(ScheduleEventStatus.SUSPENDED)
    expect(event.getStatus()).toBe(ScheduleEventStatus.SUSPENDED)

    event.changeStatus(ScheduleEventStatus.PUBLISHED)
    event.changeStatus(ScheduleEventStatus.COMPLETED)
    expect(event.getStatus()).toBe(ScheduleEventStatus.COMPLETED)

    const draft = ScheduleEvent.create(baseParams)
    expect(() => draft.changeStatus(ScheduleEventStatus.COMPLETED)).toThrow(
      InvalidScheduleEvent
    )

    const cancelled = ScheduleEvent.create(baseParams)
    cancelled.changeStatus(ScheduleEventStatus.CANCELLED)
    expect(() => cancelled.changeStatus(ScheduleEventStatus.PUBLISHED)).toThrow(
      InvalidScheduleEvent
    )
  })

  it("round-trips through primitives", () => {
    const event = ScheduleEvent.create(baseParams)
    const restored = ScheduleEvent.fromPrimitives(event.toPrimitives())

    expect(restored.getScheduleId()).toBe(event.getScheduleId())
    expect(restored.getTitle()).toBe(event.getTitle())
    expect(restored.getStatus()).toBe(ScheduleEventStatus.DRAFT)
    expect(restored.getTeams()).toEqual([])
  })
})
