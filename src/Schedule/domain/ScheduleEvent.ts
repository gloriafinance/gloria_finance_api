import { DateBR } from "@/Shared/helpers"
import { IdentifyEntity } from "@/Shared/adapter/IdentifyEntity.adapter"
import {
  AggregateRoot,
  type AggregateRelations,
} from "@abejarano/ts-mongodb-criteria"
import {
  ScheduleEventStatus,
  ScheduleEventType,
  ScheduleEventVisibility,
} from "./enums/ScheduleEventType"
import { InvalidScheduleEvent } from "./exceptions/InvalidScheduleEvent.exception"
import type {
  ScheduleEventPrimitives,
  ScheduleLocationDTO,
  ScheduleParticipantDTO,
  SchedulePersonRefDTO,
  ScheduleTeamDTO,
} from "./types/ScheduleEvent.type"

const TITLE_MAX_LENGTH = 150
const DESCRIPTION_MAX_LENGTH = 1000
const SPECIAL_PARTICIPATION_MAX_LENGTH = 500
const ROLE_MAX_LENGTH = 60

const ALLOWED_STATUS_TRANSITIONS: Record<
  ScheduleEventStatus,
  ScheduleEventStatus[]
> = {
  [ScheduleEventStatus.DRAFT]: [
    ScheduleEventStatus.PUBLISHED,
    ScheduleEventStatus.CANCELLED,
  ],
  [ScheduleEventStatus.PUBLISHED]: [
    ScheduleEventStatus.SUSPENDED,
    ScheduleEventStatus.CANCELLED,
    ScheduleEventStatus.COMPLETED,
  ],
  [ScheduleEventStatus.SUSPENDED]: [
    ScheduleEventStatus.PUBLISHED,
    ScheduleEventStatus.CANCELLED,
  ],
  [ScheduleEventStatus.CANCELLED]: [],
  [ScheduleEventStatus.COMPLETED]: [],
}

type CreateScheduleEventParams = {
  churchId: string
  type: ScheduleEventType
  title: string
  description?: string
  startsAt: Date | string
  endsAt: Date | string
  timezone: string
  location: ScheduleLocationDTO
  director: SchedulePersonRefDTO
  preacher?: SchedulePersonRefDTO
  specialParticipation?: string
  teams: ScheduleTeamDTO[]
  visibility: ScheduleEventVisibility
  createdByUserId: string
  createdAt?: Date
}

type UpdateScheduleEventParams = Omit<
  CreateScheduleEventParams,
  "churchId" | "createdByUserId" | "createdAt"
> & {
  updatedByUserId?: string
}

export class ScheduleEvent extends AggregateRoot {
  static collectionName(): string {
    return "schedule_events"
  }

  static relations(): AggregateRelations {
    return {}
  }

  private scheduleId: string
  private churchId: string
  private type: ScheduleEventType
  private title: string
  private description?: string
  private startsAt: Date
  private endsAt: Date
  private timezone: string
  private location: ScheduleLocationDTO
  private director: SchedulePersonRefDTO
  private preacher?: SchedulePersonRefDTO
  private specialParticipation?: string
  private teams: ScheduleTeamDTO[]
  private visibility: ScheduleEventVisibility
  private status: ScheduleEventStatus
  private createdAt: Date
  private createdByUserId: string
  private updatedAt?: Date
  private updatedByUserId?: string

  static create(params: CreateScheduleEventParams): ScheduleEvent {
    const event = new ScheduleEvent()
    event.scheduleId = IdentifyEntity.get("schedule")
    event.churchId = ScheduleEvent.requireString(params.churchId, "churchId")
    event.type = ScheduleEvent.requireType(params.type)
    event.title = ScheduleEvent.normalizeTitle(params.title)
    event.description = ScheduleEvent.normalizeOptionalText(
      params.description,
      "description",
      DESCRIPTION_MAX_LENGTH
    )
    event.startsAt = ScheduleEvent.requireDate(params.startsAt, "startsAt")
    event.endsAt = ScheduleEvent.requireDate(params.endsAt, "endsAt")
    ScheduleEvent.ensureValidDateRange(event.startsAt, event.endsAt)
    event.timezone = ScheduleEvent.requireString(params.timezone, "timezone")
    event.location = ScheduleEvent.normalizeLocation(params.location)
    event.director = ScheduleEvent.normalizePerson(
      params.director,
      "director",
      true
    ) as SchedulePersonRefDTO
    event.preacher = ScheduleEvent.normalizePerson(
      params.preacher,
      "preacher",
      false
    )
    event.specialParticipation = ScheduleEvent.normalizeOptionalText(
      params.specialParticipation,
      "specialParticipation",
      SPECIAL_PARTICIPATION_MAX_LENGTH
    )
    event.teams = ScheduleEvent.normalizeTeams(params.teams)
    event.visibility = ScheduleEvent.requireVisibility(params.visibility)
    event.status = ScheduleEventStatus.DRAFT
    event.createdAt = params.createdAt ?? DateBR()
    event.createdByUserId = ScheduleEvent.requireString(
      params.createdByUserId,
      "createdByUserId"
    )

    return event
  }

  static fromPrimitives(plainData: any): ScheduleEvent {
    const event = new ScheduleEvent()
    event.scheduleId = ScheduleEvent.requireString(
      plainData?.scheduleId,
      "scheduleId"
    )
    event.churchId = ScheduleEvent.requireString(
      plainData?.churchId,
      "churchId"
    )
    event.type = ScheduleEvent.requireType(plainData?.type)
    event.title = ScheduleEvent.normalizeTitle(plainData?.title)
    event.description = ScheduleEvent.normalizeOptionalText(
      plainData?.description,
      "description",
      DESCRIPTION_MAX_LENGTH
    )
    event.startsAt = ScheduleEvent.requireDate(plainData?.startsAt, "startsAt")
    event.endsAt = ScheduleEvent.requireDate(plainData?.endsAt, "endsAt")
    ScheduleEvent.ensureValidDateRange(event.startsAt, event.endsAt)
    event.timezone = ScheduleEvent.requireString(
      plainData?.timezone,
      "timezone"
    )
    event.location = ScheduleEvent.normalizeLocation(plainData?.location)
    event.director = ScheduleEvent.normalizePerson(
      plainData?.director,
      "director",
      true
    ) as SchedulePersonRefDTO
    event.preacher = ScheduleEvent.normalizePerson(
      plainData?.preacher,
      "preacher",
      false
    )
    event.specialParticipation = ScheduleEvent.normalizeOptionalText(
      plainData?.specialParticipation,
      "specialParticipation",
      SPECIAL_PARTICIPATION_MAX_LENGTH
    )
    event.teams = ScheduleEvent.normalizeTeams(plainData?.teams)
    event.visibility = ScheduleEvent.requireVisibility(plainData?.visibility)
    event.status = ScheduleEvent.requireStatus(plainData?.status)
    event.createdAt = ScheduleEvent.requireDate(
      plainData?.createdAt,
      "createdAt"
    )
    event.createdByUserId = ScheduleEvent.requireString(
      plainData?.createdByUserId,
      "createdByUserId"
    )
    event.updatedAt = ScheduleEvent.optionalDate(
      plainData?.updatedAt,
      "updatedAt"
    )
    event.updatedByUserId =
      plainData?.updatedByUserId === undefined
        ? undefined
        : String(plainData.updatedByUserId)

    return event
  }

  updateDetails(params: UpdateScheduleEventParams): void {
    this.type = ScheduleEvent.requireType(params.type)
    this.title = ScheduleEvent.normalizeTitle(params.title)
    this.description = ScheduleEvent.normalizeOptionalText(
      params.description,
      "description",
      DESCRIPTION_MAX_LENGTH
    )
    this.startsAt = ScheduleEvent.requireDate(params.startsAt, "startsAt")
    this.endsAt = ScheduleEvent.requireDate(params.endsAt, "endsAt")
    ScheduleEvent.ensureValidDateRange(this.startsAt, this.endsAt)
    this.timezone = ScheduleEvent.requireString(params.timezone, "timezone")
    this.location = ScheduleEvent.normalizeLocation(params.location)
    this.director = ScheduleEvent.normalizePerson(
      params.director,
      "director",
      true
    ) as SchedulePersonRefDTO
    this.preacher = ScheduleEvent.normalizePerson(
      params.preacher,
      "preacher",
      false
    )
    this.specialParticipation = ScheduleEvent.normalizeOptionalText(
      params.specialParticipation,
      "specialParticipation",
      SPECIAL_PARTICIPATION_MAX_LENGTH
    )
    this.teams = ScheduleEvent.normalizeTeams(params.teams)
    this.visibility = ScheduleEvent.requireVisibility(params.visibility)
    this.touch(params.updatedByUserId)
  }

  changeStatus(
    nextStatus: ScheduleEventStatus,
    updatedByUserId?: string
  ): void {
    if (nextStatus === this.status) return

    const allowed = ALLOWED_STATUS_TRANSITIONS[this.status] ?? []
    if (!allowed.includes(nextStatus)) {
      throw new InvalidScheduleEvent(
        `Invalid status transition from ${this.status} to ${nextStatus}`
      )
    }

    this.status = nextStatus
    this.touch(updatedByUserId)
  }

  getScheduleId(): string {
    return this.scheduleId
  }

  getChurchId(): string {
    return this.churchId
  }

  getType(): ScheduleEventType {
    return this.type
  }

  getTitle(): string {
    return this.title
  }

  getDescription(): string | undefined {
    return this.description
  }

  getStartsAt(): Date {
    return this.startsAt
  }

  getEndsAt(): Date {
    return this.endsAt
  }

  getTimezone(): string {
    return this.timezone
  }

  getLocation(): ScheduleLocationDTO {
    return this.location
  }

  getDirector(): SchedulePersonRefDTO {
    return this.director
  }

  getPreacher(): SchedulePersonRefDTO | undefined {
    return this.preacher
  }

  getSpecialParticipation(): string | undefined {
    return this.specialParticipation
  }

  getTeams(): ScheduleTeamDTO[] {
    return this.teams
  }

  getVisibility(): ScheduleEventVisibility {
    return this.visibility
  }

  getStatus(): ScheduleEventStatus {
    return this.status
  }

  getCreatedAt(): Date {
    return this.createdAt
  }

  getCreatedByUserId(): string {
    return this.createdByUserId
  }

  getUpdatedAt(): Date | undefined {
    return this.updatedAt
  }

  getUpdatedByUserId(): string | undefined {
    return this.updatedByUserId
  }

  toPrimitives(): ScheduleEventPrimitives {
    return {
      scheduleId: this.scheduleId,
      churchId: this.churchId,
      type: this.type,
      title: this.title,
      description: this.description,
      startsAt: this.startsAt,
      endsAt: this.endsAt,
      timezone: this.timezone,
      location: this.location,
      director: this.director,
      preacher: this.preacher,
      specialParticipation: this.specialParticipation,
      teams: this.teams,
      visibility: this.visibility,
      status: this.status,
      createdAt: this.createdAt,
      createdByUserId: this.createdByUserId,
      updatedAt: this.updatedAt,
      updatedByUserId: this.updatedByUserId,
    }
  }

  private touch(updatedByUserId?: string): void {
    if (updatedByUserId) {
      this.updatedByUserId = updatedByUserId
    }
    this.updatedAt = DateBR()
  }

  private static requireString(value: unknown, field: string): string {
    const normalized = String(value ?? "").trim()
    if (!normalized) {
      throw new InvalidScheduleEvent(`Field "${field}" is required`)
    }
    return normalized
  }

  private static normalizeTitle(value: unknown): string {
    const title = ScheduleEvent.requireString(value, "title")
    if (title.length > TITLE_MAX_LENGTH) {
      throw new InvalidScheduleEvent(
        `Title must not exceed ${TITLE_MAX_LENGTH} characters`
      )
    }
    return title
  }

  private static normalizeOptionalText(
    value: unknown,
    field: string,
    maxLength: number
  ): string | undefined {
    const normalized = String(value ?? "").trim()
    if (!normalized) return undefined
    if (normalized.length > maxLength) {
      throw new InvalidScheduleEvent(
        `Field "${field}" must not exceed ${maxLength} characters`
      )
    }
    return normalized
  }

  private static requireDate(value: unknown, field: string): Date {
    const date =
      value instanceof Date
        ? value
        : value
          ? new Date(String(value))
          : undefined

    if (!date || Number.isNaN(date.getTime())) {
      throw new InvalidScheduleEvent(`Field "${field}" must be a valid date`)
    }

    return date
  }

  private static optionalDate(value: unknown, field: string): Date | undefined {
    if (value === undefined || value === null) return undefined
    return ScheduleEvent.requireDate(value, field)
  }

  private static ensureValidDateRange(startsAt: Date, endsAt: Date): void {
    if (endsAt.getTime() <= startsAt.getTime()) {
      throw new InvalidScheduleEvent("endsAt must be after startsAt")
    }
  }

  private static requireType(value: unknown): ScheduleEventType {
    if (
      !Object.values(ScheduleEventType).includes(value as ScheduleEventType)
    ) {
      throw new InvalidScheduleEvent("Invalid schedule event type")
    }
    return value as ScheduleEventType
  }

  private static requireVisibility(value: unknown): ScheduleEventVisibility {
    if (
      !Object.values(ScheduleEventVisibility).includes(
        value as ScheduleEventVisibility
      )
    ) {
      throw new InvalidScheduleEvent("Invalid schedule event visibility")
    }
    return value as ScheduleEventVisibility
  }

  private static requireStatus(value: unknown): ScheduleEventStatus {
    if (
      !Object.values(ScheduleEventStatus).includes(value as ScheduleEventStatus)
    ) {
      throw new InvalidScheduleEvent("Invalid schedule event status")
    }
    return value as ScheduleEventStatus
  }

  private static normalizeLocation(value: unknown): ScheduleLocationDTO {
    if (!value || typeof value !== "object") {
      throw new InvalidScheduleEvent("Location is required")
    }

    const location = value as Record<string, unknown>
    return {
      name: ScheduleEvent.requireString(location.name, "location.name"),
      address: ScheduleEvent.normalizeOptionalText(
        location.address,
        "location.address",
        300
      ),
    }
  }

  private static normalizePerson(
    value: unknown,
    field: string,
    required: boolean
  ): SchedulePersonRefDTO | undefined {
    if (value === undefined || value === null) {
      if (required) {
        throw new InvalidScheduleEvent(`Field "${field}" is required`)
      }
      return undefined
    }

    if (typeof value !== "object") {
      throw new InvalidScheduleEvent(`Field "${field}" must be an object`)
    }

    const person = value as Record<string, unknown>
    return {
      memberId:
        person.memberId === undefined || person.memberId === null
          ? undefined
          : String(person.memberId).trim() || undefined,
      name: ScheduleEvent.requireString(person.name, `${field}.name`),
    }
  }

  private static normalizeTeams(value: unknown): ScheduleTeamDTO[] {
    if (!Array.isArray(value)) {
      throw new InvalidScheduleEvent("teams must be an array")
    }

    const departmentIds = new Set<string>()

    return value.map((teamValue, teamIndex) => {
      if (!teamValue || typeof teamValue !== "object") {
        throw new InvalidScheduleEvent(`teams[${teamIndex}] must be an object`)
      }

      const team = teamValue as Record<string, unknown>
      const departmentId = ScheduleEvent.requireString(
        team.departmentId,
        `teams[${teamIndex}].departmentId`
      )
      const departmentName = ScheduleEvent.requireString(
        team.departmentName,
        `teams[${teamIndex}].departmentName`
      )

      if (departmentIds.has(departmentId)) {
        throw new InvalidScheduleEvent(
          `Department ${departmentId} is duplicated in teams`
        )
      }
      departmentIds.add(departmentId)

      const participants = ScheduleEvent.normalizeParticipants(
        team.participants,
        teamIndex
      )

      return { departmentId, departmentName, participants }
    })
  }

  private static normalizeParticipants(
    value: unknown,
    teamIndex: number
  ): ScheduleParticipantDTO[] {
    if (!Array.isArray(value)) {
      throw new InvalidScheduleEvent(
        `teams[${teamIndex}].participants must be an array`
      )
    }

    const seen = new Set<string>()

    return value.map((participantValue, participantIndex) => {
      if (!participantValue || typeof participantValue !== "object") {
        throw new InvalidScheduleEvent(
          `teams[${teamIndex}].participants[${participantIndex}] must be an object`
        )
      }

      const participant = participantValue as Record<string, unknown>

      if (
        participant.confirmed !== undefined &&
        typeof participant.confirmed !== "boolean"
      ) {
        throw new InvalidScheduleEvent(
          `teams[${teamIndex}].participants[${participantIndex}].confirmed must be a boolean`
        )
      }

      const name = ScheduleEvent.requireString(
        participant.name,
        `teams[${teamIndex}].participants[${participantIndex}].name`
      )
      const memberId =
        participant.memberId === undefined || participant.memberId === null
          ? undefined
          : String(participant.memberId).trim() || undefined
      const role = ScheduleEvent.normalizeOptionalText(
        participant.role,
        `teams[${teamIndex}].participants[${participantIndex}].role`,
        ROLE_MAX_LENGTH
      )
      const key = memberId ?? `guest:${name.toLowerCase()}`
      if (seen.has(key)) {
        throw new InvalidScheduleEvent(
          `Participant ${name} is duplicated in department ${teamIndex}`
        )
      }
      seen.add(key)

      return {
        memberId,
        name,
        role,
        confirmed: participant.confirmed === true,
      }
    })
  }
}
