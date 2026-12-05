import { Logger } from "@/Shared/adapter/CustomLogger"
import { ScheduleEventNotFound } from "@/Schedule/domain/exceptions/ScheduleEventNotFoundException"
import type { IScheduleEventRepository } from "@/Schedule/domain/interfaces/ScheduleEventRepository.interface"
import type { ScheduleEvent } from "@/Schedule/domain/ScheduleEvent"
import type { ChangeScheduleEventStatusRequest } from "@/Schedule/domain/requests/ScheduleEvent.request"

export class ChangeScheduleEventStatus {
  private readonly logger = Logger(ChangeScheduleEventStatus.name)

  constructor(
    private readonly scheduleRepository: IScheduleEventRepository
  ) {}

  async execute(
    request: ChangeScheduleEventStatusRequest
  ): Promise<ScheduleEvent> {
    this.logger.info("Changing schedule event status", request)

    const event = await this.scheduleRepository.one({
      churchId: request.churchId,
      scheduleId: request.scheduleId,
    })
    if (!event) {
      throw new ScheduleEventNotFound()
    }

    event.changeStatus(request.status, request.currentUserId)
    await this.scheduleRepository.upsert(event)

    return event
  }
}
