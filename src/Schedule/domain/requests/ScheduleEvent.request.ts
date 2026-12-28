import type {
  ScheduleEventStatus,
  ScheduleEventType,
  ScheduleEventVisibility,
} from "../enums/ScheduleEventType"
import type {
  ScheduleLocationDTO,
  SchedulePersonRefDTO,
  ScheduleTeamDTO,
} from "../types/ScheduleEvent.type"

export type CreateScheduleEventBody = {
  type: ScheduleEventType
  title: string
  description?: string
  startsAt: string
  endsAt: string
  timezone: string
  location: ScheduleLocationDTO
  director: SchedulePersonRefDTO
  preacher?: SchedulePersonRefDTO
  teams: ScheduleTeamDTO[]
  visibility: ScheduleEventVisibility
}

export type CreateScheduleEventRequest = CreateScheduleEventBody & {
  churchId: string
  currentUserId: string
}

export type UpdateScheduleEventBody = {
  type: ScheduleEventType
  title: string
  description?: string
  startsAt: string
  endsAt: string
  timezone: string
  location: ScheduleLocationDTO
  director: SchedulePersonRefDTO
  preacher?: SchedulePersonRefDTO
  teams: ScheduleTeamDTO[]
  visibility: ScheduleEventVisibility
}

export type UpdateScheduleEventRequest = UpdateScheduleEventBody & {
  churchId: string
  scheduleId: string
  currentUserId: string
}

export type ListScheduleEventsQuery = {
  type?: ScheduleEventType
  visibility?: ScheduleEventVisibility
  status?: ScheduleEventStatus
  from?: string
  to?: string
  page: number
  perPage: number
}

export type ListScheduleEventsFiltersRequest = ListScheduleEventsQuery & {
  churchId: string
}

export type ChangeScheduleEventStatusBody = {
  status: ScheduleEventStatus
}

export type ChangeScheduleEventStatusRequest = {
  churchId: string
  scheduleId: string
  status: ScheduleEventStatus
  currentUserId: string
}

/** Public upcoming agenda, with an inclusive window in absolute instants. */
export type ListUpcomingScheduleEventsRequest = {
  churchId: string
  from: Date
  to: Date
  type?: ScheduleEventType
  page: number
  perPage: number
}
