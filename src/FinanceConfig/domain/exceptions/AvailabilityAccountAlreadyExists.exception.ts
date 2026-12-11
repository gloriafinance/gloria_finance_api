import { DomainException } from "@/Shared/domain"

export class AvailabilityAccountAlreadyExists extends DomainException {
  name = "AVAILABILITY_ACCOUNT_ALREADY_EXISTS"
  message = "Availability account already exists"

  constructor(name: string) {
    super()
    this.message = `Availability account with name ${name} already exists`
  }
}
