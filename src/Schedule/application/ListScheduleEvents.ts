import {
  Criteria,
  Filters,
  Operator,
  Order,
  OrderTypes,
  type Paginate,
  type FilterInputValue,
} from "@abejarano/ts-mongodb-criteria"
import { Logger } from "@/Shared/adapter/CustomLogger"
import type { IScheduleEventRepository } from "@/Schedule/domain/interfaces/ScheduleEventRepository.interface"
import type { ScheduleEvent } from "@/Schedule/domain/ScheduleEvent"
import type { ListScheduleEventsFiltersRequest } from "@/Schedule/domain/requests/ScheduleEvent.request"

export class ListScheduleEvents {
  private readonly logger = Logger(ListScheduleEvents.name)

  constructor(private readonly scheduleRepository: IScheduleEventRepository) {}

  async execute(
    request: ListScheduleEventsFiltersRequest
  ): Promise<Paginate<ScheduleEvent>> {
    this.logger.info("Listing schedule events", request)

    const filters: Array<Map<string, FilterInputValue>> = [
      new Map<string, FilterInputValue>([
        ["field", "churchId"],
        ["operator", Operator.EQUAL],
        ["value", request.churchId],
      ]),
    ]

    if (request.type) {
      filters.push(
        new Map<string, FilterInputValue>([
          ["field", "type"],
          ["operator", Operator.EQUAL],
          ["value", request.type],
        ])
      )
    }

    if (request.visibility) {
      filters.push(
        new Map<string, FilterInputValue>([
          ["field", "visibility"],
          ["operator", Operator.EQUAL],
          ["value", request.visibility],
        ])
      )
    }

    if (request.status) {
      filters.push(
        new Map<string, FilterInputValue>([
          ["field", "status"],
          ["operator", Operator.EQUAL],
          ["value", request.status],
        ])
      )
    }

    // Criteria 2.3.0 combines filters by field; an independent LTE
    // on startsAt would overwrite GTE. BETWEEN preserves the calendar range.
    if (request.from && request.to) {
      filters.push(
        new Map<string, FilterInputValue>([
          ["field", "startsAt"],
          ["operator", Operator.BETWEEN],
          [
            "value",
            { start: new Date(request.from), end: new Date(request.to) },
          ],
        ])
      )
    } else if (request.from) {
      filters.push(
        new Map<string, FilterInputValue>([
          ["field", "startsAt"],
          ["operator", Operator.GTE],
          ["value", new Date(request.from)],
        ])
      )
    } else if (request.to) {
      filters.push(
        new Map<string, FilterInputValue>([
          ["field", "startsAt"],
          ["operator", Operator.LTE],
          ["value", new Date(request.to)],
        ])
      )
    }

    return this.scheduleRepository.list(
      new Criteria(
        Filters.fromValues(filters),
        Order.fromValues("startsAt", OrderTypes.ASC),
        Number(request.perPage),
        Number(request.page)
      )
    )
  }
}
