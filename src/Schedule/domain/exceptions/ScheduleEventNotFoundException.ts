import { DomainException } from "@/Shared/domain"

export class ScheduleEventNotFound extends DomainException {
  name = "SCHEDULE_EVENT_NOT_FOUND"
  message = "The schedule event not found"
}
