import { DomainException } from "@/Shared/domain"

export class InvalidScheduleEvent extends DomainException {
  name = "INVALID_SCHEDULE_EVENT"
  message = "Invalid schedule event"

  constructor(message?: string) {
    super()
    if (message?.trim()) this.message = message.trim()
  }
}
