import {
  Criteria,
  Filters,
  Operator,
  Order,
  OrderTypes,
} from "@abejarano/ts-mongodb-criteria"
import type { IJob } from "@/package/queue/domain"
import { Logger } from "@/Shared/adapter/CustomLogger"
import { ScheduleEventStatus } from "@/Schedule/domain/enums/ScheduleEventType"
import type { IScheduleEventRepository } from "@/Schedule/domain/interfaces/ScheduleEventRepository.interface"

/**
 * Read page size. It bounds the memory of a single query and round trip, it is
 * not a stopping condition: the run keeps reading pages until nothing is left.
 */
const PAGE_SIZE = 500

/**
 * The job removes events from the very set it paginates, so the offset must
 * always be the first page. Advancing to `nextPag` would skip the events that
 * just moved up into the freed slots.
 */
const HEAD_PAGE = 1

/**
 * Moves published events whose end date has already passed to COMPLETED.
 *
 * Runs once a day after midnight, so yesterday's events close on the next
 * morning. The filter is absolute (`endsAt < now`), which makes the run time
 * only affect latency, never correctness: no event is completed before it ends,
 * regardless of the church timezone.
 *
 * Only `PUBLISHED` events are completed: suspended ones never took place and
 * drafts were never announced. The transition is applied with a conditional
 * update on `status`, so a concurrent manual change (e.g. CANCELLED) is never
 * overwritten and re-running the job never rewrites the same event twice.
 */
export class CompleteFinishedScheduleEvents implements IJob {
  private readonly logger = Logger(CompleteFinishedScheduleEvents.name)

  constructor(private readonly scheduleRepository: IScheduleEventRepository) {}

  async handle(args?: { referenceDate?: string }): Promise<void> {
    const referenceDate = args?.referenceDate
      ? new Date(args.referenceDate)
      : new Date()

    const criteria = new Criteria(
      Filters.fromValues([
        new Map<string, any>([
          ["field", "status"],
          ["operator", Operator.EQUAL],
          ["value", ScheduleEventStatus.PUBLISHED],
        ]),
        new Map<string, any>([
          ["field", "endsAt"],
          ["operator", Operator.LT],
          ["value", referenceDate],
        ]),
      ]),
      Order.fromValues("endsAt", OrderTypes.ASC),
      PAGE_SIZE,
      HEAD_PAGE
    )

    let pages = 0
    let scanned = 0
    let completed = 0

    for (;;) {
      const { results: events, nextPag } =
        await this.scheduleRepository.list(criteria)
      if (events.length === 0) break

      pages += 1

      let completedInPage = 0
      for (const event of events) {
        const transitioned = await this.scheduleRepository.completeIfPublished(
          event.getChurchId(),
          event.getScheduleId(),
          referenceDate
        )

        if (transitioned) {
          completedInPage += 1
        }
      }

      scanned += events.length
      completed += completedInPage

      // Nothing moved: those events were changed concurrently and already left
      // the filter, so re-reading the head page would return the same items.
      if (completedInPage === 0) break

      // `list` already answered whether anything is left beyond this page.
      if (nextPag === null) break
    }

    this.logger.info("Finish CompleteFinishedScheduleEvents", {
      referenceDate: referenceDate.toISOString(),
      pages,
      scanned,
      completed,
    })
  }
}
