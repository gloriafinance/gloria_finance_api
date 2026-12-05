import { NotifyScheduleDay } from "@/Schedule/application/jobs/NotifyScheduleDay"
import { ScheduleEvent } from "@/Schedule/domain/ScheduleEvent"
import {
  ScheduleEventType,
  ScheduleEventVisibility,
} from "@/Schedule/domain/enums/ScheduleEventType"
import { QueueName } from "@/package/queue/domain"

const buildChurch = () =>
  ({
    getChurchId: () => "church-1",
    getName: () => "Church",
    getTimezone: () => "America/Sao_Paulo",
    getNotificationTime: () => "09:00",
    getLang: () => "pt-BR",
    getDoctrinalBases: () => [{ title: "Base doutrinária" }],
  }) as any

const buildEvent = () =>
  ScheduleEvent.create({
    churchId: "church-1",
    type: ScheduleEventType.SUNDAY_SERVICE,
    title: "Culto de Adoración",
    startsAt: "2026-12-13T14:00:00.000Z",
    endsAt: "2026-12-13T16:00:00.000Z",
    timezone: "America/Sao_Paulo",
    location: { name: "Templo Principal" },
    director: { memberId: "member-1", name: "Pr. Juan" },
    teams: [],
    visibility: ScheduleEventVisibility.PUBLIC,
    createdByUserId: "user-1",
  })

describe("NotifyScheduleDay", () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it("queues a notification for published events of the day", async () => {
    const event = buildEvent()
    const churchRepository = {
      all: jest.fn().mockResolvedValue([buildChurch()]),
    } as any
    const scheduleRepository = {
      list: jest.fn().mockResolvedValue({
        count: 1,
        nextPag: null,
        results: [event],
      }),
    } as any
    const queueService = { dispatch: jest.fn() } as any
    const cacheService = {
      get: jest.fn().mockResolvedValue(false),
      set: jest.fn().mockResolvedValue(undefined),
    } as any

    const notificationAgent = {
      execute: jest.fn().mockResolvedValue({ title: "Title", body: "Body" }),
    } as any

    const job = new NotifyScheduleDay(
      churchRepository,
      scheduleRepository,
      queueService,
      cacheService,
      notificationAgent
    )

    await job.handle({ referenceDate: "2026-12-13T06:00:00.000Z" })

    expect(scheduleRepository.list).toHaveBeenCalledTimes(1)
    expect(notificationAgent.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Culto de Adoración",
        time: "11:00",
        activityType: ScheduleEventType.SUNDAY_SERVICE,
      })
    )
    expect(queueService.dispatch).toHaveBeenCalledWith(
      QueueName.NotifyFCMJob,
      expect.objectContaining({
        churchId: "church-1",
        title: "Title",
        body: "Body",
        data: expect.objectContaining({
          id: event.getScheduleId(),
        }),
      }),
      expect.objectContaining({
        delayMs: 6 * 60 * 60 * 1000,
      })
    )
    expect(cacheService.set).toHaveBeenCalledWith(
      `schedule-day:queued:church-1:${event.getScheduleId()}:2026-12-13`,
      true,
      60 * 60 * 48
    )
  })

  it("skips events already queued for the day", async () => {
    const event = buildEvent()
    const churchRepository = {
      all: jest.fn().mockResolvedValue([buildChurch()]),
    } as any
    const scheduleRepository = {
      list: jest.fn().mockResolvedValue({
        count: 1,
        nextPag: null,
        results: [event],
      }),
    } as any
    const queueService = { dispatch: jest.fn() } as any
    const cacheService = {
      get: jest.fn().mockResolvedValue(true),
      set: jest.fn(),
    } as any

    const notificationAgent = {
      execute: jest.fn(),
    } as any

    const job = new NotifyScheduleDay(
      churchRepository,
      scheduleRepository,
      queueService,
      cacheService,
      notificationAgent
    )

    await job.handle({ referenceDate: "2026-12-13T06:00:00.000Z" })

    expect(queueService.dispatch).not.toHaveBeenCalled()
    expect(cacheService.set).not.toHaveBeenCalled()
  })
})
