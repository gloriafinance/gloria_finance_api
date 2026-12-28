import type { AccountType } from "@/FinanceConfig/domain/enums/AccountType.enum"
import type { DomainEvent } from "@/package/events"

type request = {
  balance: number
  churchId: string
  accountName: string
  accountType: AccountType
  source: string
  symbol: string
}
export class CreateAvailabilityAccountDomainEvent implements DomainEvent {
  static readonly EVENT_NAME = "availability-account.event"
  readonly eventName: string = CreateAvailabilityAccountDomainEvent.EVENT_NAME
  readonly occurredOn: Date

  constructor(readonly payload: request) {
    this.occurredOn = new Date()
  }
}
