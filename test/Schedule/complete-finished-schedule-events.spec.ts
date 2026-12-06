import { CompleteFinishedScheduleEvents } from "@/Schedule/application/jobs/CompleteFinishedScheduleEvents"
import { ScheduleEvent } from "@/Schedule/domain/ScheduleEvent"
import {
  ScheduleEventType,
  ScheduleEventVisibility,
} from "@/Schedule/domain/enums/ScheduleEventType"

const REFERENCE_DATE = "2026-12-07T00:00:00.000Z"

const buildEvent = (scheduleId: string) => {
  const event = ScheduleEvent.create({
    churchId: "church-1",
    type: ScheduleEventType.SUNDAY_SERVICE,
    title: "Culto de Adoración",
    startsAt: "2026-12-06T18:00:00.000Z",
    endsAt: "2026-12-06T20:00:00.000Z",
    timezone: "America/Sao_Paulo",
    location: { name: "Templo Principal" },
    director: { memberId: "member-1", name: "Pr. Juan" },
    teams: [],
    visibility: ScheduleEventVisibility.PUBLIC,
    createdByUserId: "user-1",
  })

  jest.spyOn(event, "getScheduleId").mockReturnValue(scheduleId)
  return event
}

describe("CompleteFinishedScheduleEvents", () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it("completes every finished event using the reference date", async () => {
    const first = buildEvent("schedule-1")
    const second = buildEvent("schedule-2")
    const scheduleRepository = {
      list: jest.fn().mockResolvedValue({
        count: 2,
        nextPag: null,
        results: [first, second],
      }),
      completeIfPublished: jest.fn().mockResolvedValue(true),
    } as any

    const job = new CompleteFinishedScheduleEvents(scheduleRepository)

    await job.handle({ referenceDate: REFERENCE_DATE })

    expect(scheduleRepository.list).toHaveBeenCalledTimes(1)
    expect(scheduleRepository.completeIfPublished).toHaveBeenCalledTimes(2)
    expect(scheduleRepository.completeIfPublished).toHaveBeenNthCalledWith(
      1,
      "church-1",
      "schedule-1",
      new Date(REFERENCE_DATE)
    )
    expect(scheduleRepository.completeIfPublished).toHaveBeenNthCalledWith(
      2,
      "church-1",
      "schedule-2",
      new Date(REFERENCE_DATE)
    )
  })

  it("keeps going when a concurrent change already moved the event", async () => {
    const concurrent = buildEvent("schedule-1")
    const finished = buildEvent("schedule-2")
    const scheduleRepository = {
      list: jest.fn().mockResolvedValue({
        count: 2,
        nextPag: null,
        results: [concurrent, finished],
      }),
      completeIfPublished: jest
        .fn()
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true),
    } as any

    const job = new CompleteFinishedScheduleEvents(scheduleRepository)

    await expect(
      job.handle({ referenceDate: REFERENCE_DATE })
    ).resolves.toBeUndefined()

    expect(scheduleRepository.completeIfPublished).toHaveBeenCalledTimes(2)
  })

  it("does not touch events when nothing has finished", async () => {
    const scheduleRepository = {
      list: jest.fn().mockResolvedValue({
        count: 0,
        nextPag: null,
        results: [],
      }),
      completeIfPublished: jest.fn(),
    } as any

    const job = new CompleteFinishedScheduleEvents(scheduleRepository)

    await job.handle({ referenceDate: REFERENCE_DATE })

    expect(scheduleRepository.list).toHaveBeenCalledTimes(1)
    expect(scheduleRepository.completeIfPublished).not.toHaveBeenCalled()
  })

  it("drains the backlog while nextPag reports more events", async () => {
    const buildPage = (prefix: string, size: number) =>
      Array.from({ length: size }, (_, index) =>
        buildEvent(`${prefix}-${index}`)
      )

    const scheduleRepository = {
      list: jest
        .fn()
        .mockResolvedValueOnce({
          count: 1200,
          nextPag: 2,
          results: buildPage("page-1", 500),
        })
        .mockResolvedValueOnce({
          count: 700,
          nextPag: 2,
          results: buildPage("page-2", 500),
        })
        .mockResolvedValueOnce({
          count: 200,
          nextPag: null,
          results: buildPage("page-3", 200),
        }),
      completeIfPublished: jest.fn().mockResolvedValue(true),
    } as any

    const job = new CompleteFinishedScheduleEvents(scheduleRepository)

    await job.handle({ referenceDate: REFERENCE_DATE })

    expect(scheduleRepository.list).toHaveBeenCalledTimes(3)
    expect(scheduleRepository.completeIfPublished).toHaveBeenCalledTimes(1200)

    // Completed events leave the filter, so the offset must never leave page 1.
    expect(
      scheduleRepository.list.mock.calls.map(
        ([criteria]: [{ currentPage: number }]) => criteria.currentPage
      )
    ).toEqual([1, 1, 1])
  })

  it("stops instead of looping when a full page changes nothing", async () => {
    const fullPage = Array.from({ length: 500 }, (_, index) =>
      buildEvent(`schedule-${index}`)
    )
    const scheduleRepository = {
      list: jest
        .fn()
        .mockResolvedValue({ count: 1200, nextPag: 2, results: fullPage }),
      completeIfPublished: jest.fn().mockResolvedValue(false),
    } as any

    const job = new CompleteFinishedScheduleEvents(scheduleRepository)

    await job.handle({ referenceDate: REFERENCE_DATE })

    expect(scheduleRepository.list).toHaveBeenCalledTimes(1)
    expect(scheduleRepository.completeIfPublished).toHaveBeenCalledTimes(500)
  })
})
