import type { IRepository } from "@abejarano/ts-mongodb-criteria"
import { ScheduleEvent } from "../ScheduleEvent"

export interface IScheduleEventRepository
  extends IRepository<ScheduleEvent> {}
