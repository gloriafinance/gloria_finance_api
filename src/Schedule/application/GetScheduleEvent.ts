import { Logger } from "@/Shared/adapter/CustomLogger"
import { ScheduleEventNotFound } from "@/Schedule/domain/exceptions/ScheduleEventNotFoundException"
import type { IScheduleEventRepository } from "@/Schedule/domain/interfaces/ScheduleEventRepository.interface"
import type { ScheduleEvent } from "@/Schedule/domain/ScheduleEvent"

export class GetScheduleEvent {
  private readonly logger = Logger(GetScheduleEvent.name)

  constructor(
    private readonly scheduleRepository: IScheduleEventRepository
  ) {}

  async execute(params: {
    churchId: string
    scheduleId: string
  }): Promise<ScheduleEvent> {
    this.logger.info("Fetching schedule event", params)

    const event = await this.scheduleRepository.one({
      churchId: params.churchId,
      scheduleId: params.scheduleId,
    })
    if (!event) {
      throw new ScheduleEventNotFound()
    }

    return event
  }
}
