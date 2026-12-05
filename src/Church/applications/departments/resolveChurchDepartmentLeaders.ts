import {
  Criteria,
  Filters,
  Operator,
  Order,
} from "@abejarano/ts-mongodb-criteria"
import { InvalidChurchDepartment } from "@/Church/domain/exceptions/InvalidChurchDepartment.exception"
import { MemberStatus } from "@/Church/domain/enums/MemberStatus.enum"
import type {
  ChurchDepartmentLeaderDTO,
  ChurchDepartmentLeaderInput,
} from "@/Church/domain/types/ChurchDepartment.type"
import type { IMemberRepository } from "@/Church/domain/interfaces/MemberRepository.interface"

export async function resolveChurchDepartmentLeaders(params: {
  churchId: string
  leaders: ChurchDepartmentLeaderInput[] | undefined
  memberRepository: IMemberRepository
}): Promise<ChurchDepartmentLeaderDTO[]> {
  const { churchId, leaders = [], memberRepository } = params

  if (!leaders.length) return []

  const seenMemberIds = new Set<string>()
  for (const leader of leaders) {
    const memberId = String(leader.memberId ?? "").trim()
    const role = String(leader.role ?? "").trim()

    if (!memberId) {
      throw new InvalidChurchDepartment("Leader memberId is required")
    }
    if (!role) {
      throw new InvalidChurchDepartment("Leader role is required")
    }
    if (seenMemberIds.has(memberId)) {
      throw new InvalidChurchDepartment(
        "The same member cannot be assigned as leader more than once"
      )
    }
    seenMemberIds.add(memberId)
  }

  const memberIds = Array.from(seenMemberIds)

  const criteria = new Criteria(
    Filters.fromValues([
      new Map<string, any>([
        ["field", "church.churchId"],
        ["operator", Operator.EQUAL],
        ["value", churchId],
      ]),
      new Map<string, any>([
        ["field", "memberId"],
        ["operator", Operator.IN],
        ["value", memberIds],
      ]),
      new Map<string, any>([
        ["field", "status"],
        ["operator", Operator.EQUAL],
        ["value", MemberStatus.APPROVED],
      ]),
    ]),
    Order.none(),
    memberIds.length,
    1
  )

  const { results } = await memberRepository.list(criteria)
  const membersById = new Map(
    results.map((member) => [member.getMemberId(), member])
  )

  return leaders.map((leader) => {
    const memberId = String(leader.memberId ?? "").trim()
    const role = String(leader.role ?? "").trim()
    const member = membersById.get(memberId)

    if (!member) {
      throw new InvalidChurchDepartment(
        `Member ${memberId} is not an approved member of this church`
      )
    }

    return {
      memberId,
      name: member.getName(),
      role,
    }
  })
}
