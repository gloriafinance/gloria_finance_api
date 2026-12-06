import type { IRepository } from "@abejarano/ts-mongodb-criteria"
import { ScheduleEvent } from "../ScheduleEvent"

export interface IScheduleEventRepository extends IRepository<ScheduleEvent> {
  /**
   * Atomically moves a published event to COMPLETED.
   *
   * @returns `true` only when this call performed the transition.
   */
  completeIfPublished(
    churchId: string,
    scheduleId: string,
    completedAt: Date
  ): Promise<boolean>
}
