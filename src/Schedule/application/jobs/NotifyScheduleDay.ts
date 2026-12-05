import type { Church } from "@/Church/domain/Church"
import { ChurchStatus } from "@/Church/domain/enums/ChurchStatus.enum"
import type { IChurchRepository } from "@/Church/domain/interfaces/ChurchRepository.interface"
import { ScheduleEventStatus } from "@/Schedule/domain/enums/ScheduleEventType"
import type { IScheduleEventRepository } from "@/Schedule/domain/interfaces/ScheduleEventRepository.interface"
import type { ScheduleEvent } from "@/Schedule/domain/ScheduleEvent"
import { Logger } from "@/Shared/adapter/CustomLogger"
import {
  Criteria,
  Filters,
  Operator,
  Order,
  OrderTypes,
} from "@abejarano/ts-mongodb-criteria"
import {
  type IJob,
  type IQueueService,
  QueueName,
} from "@/package/queue/domain"
import {
  type NotificationRequest,
  NotificationsTopic,
} from "@/PushNotifications/domain"
import type { ICacheService } from "@/Shared/domain"
import type { NotificationEventsAgent } from "@/Schedule/application/jobs/agents/NotificationEvents.agent.ts"
import dayjs, { type Dayjs } from "dayjs"
import utc from "dayjs/plugin/utc"
import timezone from "dayjs/plugin/timezone"

dayjs.extend(utc)
dayjs.extend(timezone)

const DEFAULT_TIMEZONE = "America/Sao_Paulo"
const DEFAULT_NOTIFICATION_TIME = "09:00"

export class NotifyScheduleDay implements IJob {
  private readonly logger = Logger(NotifyScheduleDay.name)

  constructor(
    private readonly churchRepository: IChurchRepository,
    private readonly scheduleRepository: IScheduleEventRepository,
    private queueService: IQueueService,
    private readonly cacheService: ICacheService,
    private readonly notificationAgent: NotificationEventsAgent
  ) {}

  async handle(args: any) {
    const referenceDate = args?.referenceDate
      ? new Date(args.referenceDate)
      : new Date()
    const churches = await this.churchRepository.all({
      status: ChurchStatus.ACTIVE,
    })

    await Promise.all(
      churches.map((church) => this.processChurch(church, referenceDate))
    )

    this.logger.info("Finish NotifyScheduleDay")
  }

  private async processChurch(
    church: Church,
    referenceDate: Date
  ): Promise<void> {
    const churchTimezone = church.getTimezone() || DEFAULT_TIMEZONE
    const notificationTime =
      church.getNotificationTime() || DEFAULT_NOTIFICATION_TIME
    const localNow = dayjs(referenceDate).tz(churchTimezone)
    const startOfDay = localNow.startOf("day")
    const endOfDay = startOfDay.add(1, "day")
    const dayKey = startOfDay.format("YYYY-MM-DD")

    const criteria = new Criteria(
      Filters.fromValues([
        new Map<string, any>([
          ["field", "churchId"],
          ["operator", Operator.EQUAL],
          ["value", church.getChurchId()],
        ]),
        new Map<string, any>([
          ["field", "status"],
          ["operator", Operator.EQUAL],
          ["value", ScheduleEventStatus.PUBLISHED],
        ]),
        new Map<string, any>([
          ["field", "startsAt"],
          ["operator", Operator.GTE],
          ["value", startOfDay.toDate()],
        ]),
        new Map<string, any>([
          ["field", "startsAt"],
          ["operator", Operator.LT],
          ["value", endOfDay.toDate()],
        ]),
      ]),
      Order.fromValues("startsAt", OrderTypes.ASC),
      1000,
      1
    )

    const { results: events } = await this.scheduleRepository.list(criteria)

    await Promise.all(
      events.map((event) =>
        this.queueEventNotification(
          church,
          event,
          churchTimezone,
          notificationTime,
          dayKey,
          localNow
        )
      )
    )
  }

  private async queueEventNotification(
    church: Church,
    event: ScheduleEvent,
    churchTimezone: string,
    notificationTime: string,
    dayKey: string,
    localNow: Dayjs
  ): Promise<void> {
    const cacheKey = `schedule-day:queued:${church.getChurchId()}:${event.getScheduleId()}:${dayKey}`

    if (await this.cacheService.get<boolean>(cacheKey)) {
      this.logger.info(`Skipping already queued schedule reminder ${cacheKey}`)
      return
    }

    const [hours, minutes] = notificationTime.split(":").map(Number)
    const reminderAt = localNow
      .startOf("day")
      .hour(hours ?? 9)
      .minute(minutes ?? 0)
      .second(0)
      .millisecond(0)
    const delayMs = Math.max(0, reminderAt.diff(localNow, "millisecond"))
    const eventTimezone = event.getTimezone() || churchTimezone
    const eventTime = dayjs(event.getStartsAt())
      .tz(eventTimezone)
      .format("HH:mm")

    const notificationData = await this.notificationAgent.execute({
      church_doctrinal_profile_text: church
        .getDoctrinalBases()
        .map((base) => base.title)
        .filter(Boolean)
        .join(". "),
      lang: church.getLang(),
      title: event.getTitle(),
      activityType: event.getType(),
      time: eventTime,
    })

    this.queueService.dispatch<NotificationRequest>(
      QueueName.NotifyFCMJob,
      {
        churchId: church.getChurchId(),
        title: notificationData.title,
        body: notificationData.body,
        data: {
          type: NotificationsTopic.EVENT_NEW,
          id: event.getScheduleId(),
          deepLink: "/member/schedule",
        },
      },
      {
        jobId: `schedule-day-${church.getChurchId()}-${event.getScheduleId()}-${dayKey}`,
        delayMs,
      }
    )

    await this.cacheService.set(cacheKey, true, 60 * 60 * 48)
  }
}
