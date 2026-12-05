import { DomainException } from "@/Shared/domain"

export class InvalidChurchDepartment extends DomainException {
  name = "INVALID_CHURCH_DEPARTMENT"
  message = "Invalid church department"

  constructor(message?: string) {
    super()
    if (message?.trim()) this.message = message.trim()
  }
}
