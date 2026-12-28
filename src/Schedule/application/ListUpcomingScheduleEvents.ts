import {
  Criteria,
  Filters,
  Operator,
  Order,
  OrderTypes,
  type FilterInputValue,
  type Paginate,
} from "@abejarano/ts-mongodb-criteria"
import {
  ScheduleEventStatus,
  ScheduleEventVisibility,
  ScheduleEventType,
  type IScheduleEventRepository,
  type ListUpcomingScheduleEventsRequest,
  type UpcomingScheduleEventDTO,
} from "@/Schedule/domain"
import { GenericException } from "@/Shared/domain"

const MAX_WINDOW_MS = 90 * 24 * 60 * 60 * 1000
const MAX_PAGE = 1000
const MAX_PER_PAGE = 50

export class ListUpcomingScheduleEvents {
  constructor(private readonly scheduleRepository: IScheduleEventRepository) {}

  async execute(
    request: ListUpcomingScheduleEventsRequest
  ): Promise<Paginate<UpcomingScheduleEventDTO>> {
    if (
      typeof request.churchId !== "string" ||
      !request.churchId ||
      request.churchId.trim() !== request.churchId ||
      !(request.from instanceof Date) ||
      !(request.to instanceof Date) ||
      !Number.isFinite(request.from.getTime()) ||
      !Number.isFinite(request.to.getTime()) ||
      request.to < request.from ||
      request.to.getTime() - request.from.getTime() > MAX_WINDOW_MS ||
      !Number.isInteger(request.page) ||
      request.page < 1 ||
      request.page > MAX_PAGE ||
      !Number.isInteger(request.perPage) ||
      request.perPage < 1 ||
      request.perPage > MAX_PER_PAGE ||
      (request.type !== undefined &&
        !Object.values(ScheduleEventType).includes(request.type))
    ) {
      throw new GenericException("Invalid upcoming schedule filters")
    }

    // Interval overlap includes an event that began before the window but
    // has not finished at its start. Filter and paginate before projection.
    const filters: Map<string, FilterInputValue>[] = [
      new Map([
        ["field", "churchId"],
        ["operator", Operator.EQUAL],
        ["value", request.churchId],
      ]),
      new Map([
        ["field", "visibility"],
        ["operator", Operator.EQUAL],
        ["value", ScheduleEventVisibility.PUBLIC],
      ]),
      new Map([
        ["field", "status"],
        ["operator", Operator.EQUAL],
        ["value", ScheduleEventStatus.PUBLISHED],
      ]),
      new Map<string, FilterInputValue>([
        ["field", "endsAt"],
        ["operator", Operator.GTE],
        ["value", request.from],
      ]),
      new Map<string, FilterInputValue>([
        ["field", "startsAt"],
        ["operator", Operator.LTE],
        ["value", request.to],
      ]),
    ]
    if (request.type !== undefined) {
      filters.push(
        new Map([
          ["field", "type"],
          ["operator", Operator.EQUAL],
          ["value", request.type],
        ])
      )
    }
    const result = await this.scheduleRepository.list(
      new Criteria(
        Filters.fromValues(filters),
        Order.fromValues("startsAt", OrderTypes.ASC),
        request.perPage,
        request.page
      )
    )

    return {
      count: result.count,
      nextPag: result.nextPag,
      results: result.results.map((event) => {
        const startsAt = event.getStartsAt()
        const endsAt = event.getEndsAt()
        if (
          event.getChurchId() !== request.churchId ||
          event.getVisibility() !== ScheduleEventVisibility.PUBLIC ||
          event.getStatus() !== ScheduleEventStatus.PUBLISHED ||
          !(startsAt instanceof Date) ||
          !(endsAt instanceof Date) ||
          !Number.isFinite(startsAt.getTime()) ||
          !Number.isFinite(endsAt.getTime()) ||
          endsAt <= startsAt ||
          endsAt < request.from ||
          startsAt > request.to ||
          (request.type !== undefined && event.getType() !== request.type)
        ) {
          throw new GenericException("Invalid upcoming schedule event")
        }
        return {
          type: event.getType(),
          title: event.getTitle(),
          startsAt,
          endsAt,
          timezone: event.getTimezone(),
          location: { name: event.getLocation().name },
        }
      }),
    }
  }
}
