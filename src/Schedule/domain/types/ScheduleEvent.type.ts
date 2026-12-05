import type {
  ScheduleEventStatus,
  ScheduleEventType,
  ScheduleEventVisibility,
} from "../enums/ScheduleEventType"

export type ScheduleLocationDTO = {
  name: string
  address?: string
}

export type SchedulePersonRefDTO = {
  memberId?: string
  name: string
}

export type ScheduleParticipantDTO = {
  memberId?: string
  name: string
  role?: string
  confirmed?: boolean
}

export type ScheduleTeamDTO = {
  departmentId: string
  departmentName: string
  participants: ScheduleParticipantDTO[]
}

export type ScheduleEventDTO = {
  scheduleId: string
  churchId: string
  type: ScheduleEventType
  title: string
  description?: string
  startsAt: Date
  endsAt: Date
  timezone: string
  location: ScheduleLocationDTO
  director: SchedulePersonRefDTO
  preacher?: SchedulePersonRefDTO
  specialParticipation?: string
  teams: ScheduleTeamDTO[]
  visibility: ScheduleEventVisibility
  status: ScheduleEventStatus
  createdAt: Date
  createdByUserId: string
  updatedAt?: Date
  updatedByUserId?: string
}

export type ScheduleEventPrimitives = ScheduleEventDTO
