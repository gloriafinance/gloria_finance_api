import { Logger } from "@/Shared/adapter/CustomLogger"
import { ScheduleEvent } from "@/Schedule/domain/ScheduleEvent"
import type { CreateScheduleEventRequest } from "@/Schedule/domain/requests/ScheduleEvent.request"
import type { IScheduleEventRepository } from "@/Schedule/domain/interfaces/ScheduleEventRepository.interface"
import { ChurchNotFound } from "@/Church/domain/exceptions/ChurchNotFound.exception"
import type { IChurchRepository } from "@/Church/domain/interfaces/ChurchRepository.interface"

export class CreateScheduleEvent {
  private readonly logger = Logger(CreateScheduleEvent.name)

  constructor(
    private readonly scheduleRepository: IScheduleEventRepository,
    private readonly churchRepository: IChurchRepository
  ) {}

  async execute(
    request: CreateScheduleEventRequest
  ): Promise<ScheduleEvent> {
    this.logger.info("Creating schedule event", request)

    const church = await this.churchRepository.one({
      churchId: request.churchId,
    })
    if (!church) {
      throw new ChurchNotFound()
    }

    const event = ScheduleEvent.create({
      churchId: request.churchId,
      type: request.type,
      title: request.title,
      description: request.description,
      startsAt: request.startsAt,
      endsAt: request.endsAt,
      timezone: request.timezone,
      location: request.location,
      director: request.director,
      preacher: request.preacher,
      specialParticipation: request.specialParticipation,
      teams: request.teams,
      visibility: request.visibility,
      createdByUserId: request.currentUserId,
    })

    await this.scheduleRepository.upsert(event)

    return event
  }
}
