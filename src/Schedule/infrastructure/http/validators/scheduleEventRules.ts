import { ScheduleEventType, ScheduleEventVisibility } from "@/Schedule/domain"

const typeValues = Object.values(ScheduleEventType).join(",")
const visibilityValues = Object.values(ScheduleEventVisibility).join(",")

export function buildScheduleEventRules(payload: any): Record<string, any> {
  const rules: Record<string, any> = {
    type: `required|string|in:${typeValues}`,
    title: "required|string|maxLength:150",
    description: "sometimes|string|maxLength:1000",
    startsAt: "required|string",
    endsAt: "required|string",
    timezone: "required|string",
    "location.name": "required|string",
    "location.address": "sometimes|string|maxLength:300",
    "director.name": "required|string",
    "director.memberId": "sometimes|string",
    "preacher.name": "sometimes|string",
    "preacher.memberId": "sometimes|string",
    specialParticipation: "sometimes|string|maxLength:500",
    teams: "array",
    visibility: `required|string|in:${visibilityValues}`,
  }

  if (Array.isArray(payload?.teams) && payload.teams.length > 0) {
    rules["teams.*.departmentId"] = "required|string"
    rules["teams.*.departmentName"] = "required|string"
    rules["teams.*.participants"] = "required|array"

    const hasParticipants = payload.teams.some(
      (team: any) =>
        Array.isArray(team?.participants) && team.participants.length > 0
    )

    if (hasParticipants) {
      rules["teams.*.participants.*.name"] = "required|string"
      rules["teams.*.participants.*.memberId"] = "sometimes|string"
      rules["teams.*.participants.*.role"] = "sometimes|string|maxLength:60"
      rules["teams.*.participants.*.confirmed"] = "sometimes|boolean"
    }
  }

  return rules
}
