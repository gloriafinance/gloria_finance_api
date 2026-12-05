import { Logger } from "@/Shared/adapter/CustomLogger"
import { ScheduleEventNotFound } from "@/Schedule/domain/exceptions/ScheduleEventNotFoundException"
import type { IScheduleEventRepository } from "@/Schedule/domain/interfaces/ScheduleEventRepository.interface"
import type { ScheduleEvent } from "@/Schedule/domain/ScheduleEvent"
import type { UpdateScheduleEventRequest } from "@/Schedule/domain/requests/ScheduleEvent.request"
import type { IMemberRepository } from "@/Church/domain/interfaces/MemberRepository.interface"
import type { IChurchDepartmentRepository } from "@/Church/domain/interfaces/ChurchDepartmentRepository.interface"
import { resolveScheduleEventAssignments } from "./helpers/resolveScheduleEventAssignments"

export class UpdateScheduleEvent {
  private readonly logger = Logger(UpdateScheduleEvent.name)

  constructor(
    private readonly scheduleRepository: IScheduleEventRepository,
    private readonly memberRepository: IMemberRepository,
    private readonly departmentRepository: IChurchDepartmentRepository
  ) {}

  async execute(request: UpdateScheduleEventRequest): Promise<ScheduleEvent> {
    this.logger.info("Updating schedule event", request)

    const event = await this.scheduleRepository.one({
      churchId: request.churchId,
      scheduleId: request.scheduleId,
    })
    if (!event) {
      throw new ScheduleEventNotFound()
    }

    const assignments = await resolveScheduleEventAssignments({
      churchId: request.churchId,
      director: request.director,
      preacher: request.preacher,
      teams: request.teams,
      memberRepository: this.memberRepository,
      departmentRepository: this.departmentRepository,
    })

    event.updateDetails({
      type: request.type,
      title: request.title,
      description: request.description,
      startsAt: request.startsAt,
      endsAt: request.endsAt,
      timezone: request.timezone,
      location: request.location,
      director: assignments.director,
      preacher: assignments.preacher,
      specialParticipation: request.specialParticipation,
      teams: assignments.teams,
      visibility: request.visibility,
      updatedByUserId: request.currentUserId,
    })

    await this.scheduleRepository.upsert(event)

    return event
  }
}
