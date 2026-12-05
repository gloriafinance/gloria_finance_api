import {
  Criteria,
  Filters,
  Operator,
  Order,
} from "@abejarano/ts-mongodb-criteria"
import { MemberStatus } from "@/Church/domain/enums/MemberStatus.enum"
import type { IMemberRepository } from "@/Church/domain/interfaces/MemberRepository.interface"
import type { IChurchDepartmentRepository } from "@/Church/domain/interfaces/ChurchDepartmentRepository.interface"
import { InvalidScheduleEvent } from "@/Schedule/domain/exceptions/InvalidScheduleEvent.exception"
import type {
  ScheduleParticipantDTO,
  SchedulePersonRefDTO,
  ScheduleTeamDTO,
} from "@/Schedule/domain/types/ScheduleEvent.type"

type ResolveScheduleEventAssignmentsParams = {
  churchId: string
  director: SchedulePersonRefDTO
  preacher?: SchedulePersonRefDTO
  teams: ScheduleTeamDTO[]
  memberRepository: IMemberRepository
  departmentRepository: IChurchDepartmentRepository
}

type ResolvedScheduleEventAssignments = {
  director: SchedulePersonRefDTO
  preacher?: SchedulePersonRefDTO
  teams: ScheduleTeamDTO[]
}

export async function resolveScheduleEventAssignments(
  params: ResolveScheduleEventAssignmentsParams
): Promise<ResolvedScheduleEventAssignments> {
  const {
    churchId,
    director,
    preacher,
    teams,
    memberRepository,
    departmentRepository,
  } = params

  const memberIds = new Set<string>()
  const collectMemberId = (person?: SchedulePersonRefDTO) => {
    const memberId = person?.memberId?.trim()
    if (memberId) memberIds.add(memberId)
  }

  collectMemberId(director)
  collectMemberId(preacher)
  teams.forEach((team, teamIndex) => {
    if (!Array.isArray(team.participants)) {
      throw new InvalidScheduleEvent(
        `teams[${teamIndex}].participants must be an array`
      )
    }
    team.participants.forEach((participant) => collectMemberId(participant))
  })

  const membersById = new Map<string, { getName: () => string }>()

  if (memberIds.size > 0) {
    const memberCriteria = new Criteria(
      Filters.fromValues([
        new Map<string, any>([
          ["field", "church.churchId"],
          ["operator", Operator.EQUAL],
          ["value", churchId],
        ]),
        new Map<string, any>([
          ["field", "memberId"],
          ["operator", Operator.IN],
          ["value", Array.from(memberIds)],
        ]),
        new Map<string, any>([
          ["field", "status"],
          ["operator", Operator.EQUAL],
          ["value", MemberStatus.APPROVED],
        ]),
      ]),
      Order.none(),
      memberIds.size,
      1
    )

    const { results } = await memberRepository.list(memberCriteria)
    results.forEach((member) => {
      membersById.set(member.getMemberId(), member)
    })
  }

  const resolvePerson = (
    person: SchedulePersonRefDTO | undefined,
    field: string
  ): SchedulePersonRefDTO | undefined => {
    if (!person) return undefined

    const memberId = person.memberId?.trim()
    if (memberId) {
      const member = membersById.get(memberId)
      if (!member) {
        throw new InvalidScheduleEvent(
          `${field} is not an approved member of this church`
        )
      }
      return { memberId, name: member.getName() }
    }

    const name = person.name?.trim()
    if (!name) {
      throw new InvalidScheduleEvent(`${field}.name is required`)
    }
    return { name }
  }

  const resolvedDirector = resolvePerson(director, "director")
  if (!resolvedDirector) {
    throw new InvalidScheduleEvent("director is required")
  }

  const resolvedPreacher = resolvePerson(preacher, "preacher")

  const departmentIds = Array.from(
    new Set(
      teams
        .map((team) => team.departmentId?.trim())
        .filter((departmentId): departmentId is string => Boolean(departmentId))
    )
  )

  const departmentsById = new Map<string, { getName: () => string }>()

  if (departmentIds.length > 0) {
    const departmentCriteria = new Criteria(
      Filters.fromValues([
        new Map<string, any>([
          ["field", "churchId"],
          ["operator", Operator.EQUAL],
          ["value", churchId],
        ]),
        new Map<string, any>([
          ["field", "isActive"],
          ["operator", Operator.EQUAL],
          ["value", true],
        ]),
        new Map<string, any>([
          ["field", "departmentId"],
          ["operator", Operator.IN],
          ["value", departmentIds],
        ]),
      ]),
      Order.asc("nameKey"),
      departmentIds.length,
      1
    )

    const { results } = await departmentRepository.list(departmentCriteria)
    results.forEach((department) => {
      departmentsById.set(department.getDepartmentId(), department)
    })
  }

  const resolveParticipant = (
    participant: ScheduleParticipantDTO,
    teamIndex: number,
    participantIndex: number
  ): ScheduleParticipantDTO => {
    const field = `teams[${teamIndex}].participants[${participantIndex}]`

    if (
      participant.confirmed !== undefined &&
      typeof participant.confirmed !== "boolean"
    ) {
      throw new InvalidScheduleEvent(`${field}.confirmed must be a boolean`)
    }

    const memberId = participant.memberId?.trim()

    if (memberId) {
      const member = membersById.get(memberId)
      if (!member) {
        throw new InvalidScheduleEvent(
          `${field}.memberId is not an approved member of this church`
        )
      }
      return {
        memberId,
        name: member.getName(),
        role: participant.role?.trim() || undefined,
        confirmed: participant.confirmed === true,
      }
    }

    const name = participant.name?.trim()
    if (!name) {
      throw new InvalidScheduleEvent(`${field}.name is required`)
    }

    return {
      name,
      role: participant.role?.trim() || undefined,
      confirmed: participant.confirmed === true,
    }
  }

  const resolvedTeams = teams.map((team, teamIndex) => {
    const departmentId = team.departmentId?.trim()
    if (!departmentId) {
      throw new InvalidScheduleEvent(
        `teams[${teamIndex}].departmentId is required`
      )
    }

    const department = departmentsById.get(departmentId)
    if (!department) {
      throw new InvalidScheduleEvent(
        `teams[${teamIndex}].departmentId is not an active department of this church`
      )
    }

    if (!Array.isArray(team.participants)) {
      throw new InvalidScheduleEvent(
        `teams[${teamIndex}].participants must be an array`
      )
    }

    return {
      departmentId,
      departmentName: department.getName(),
      participants: team.participants.map((participant, participantIndex) =>
        resolveParticipant(participant, teamIndex, participantIndex)
      ),
    }
  })

  return {
    director: resolvedDirector,
    preacher: resolvedPreacher,
    teams: resolvedTeams,
  }
}
