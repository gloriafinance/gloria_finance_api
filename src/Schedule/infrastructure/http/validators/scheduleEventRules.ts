import { ScheduleEventType, ScheduleEventVisibility } from "@/Schedule/domain"

const typeValues = Object.values(ScheduleEventType).join(",")
const visibilityValues = Object.values(ScheduleEventVisibility).join(",")

export const scheduleEventRules = {
  type: `required|string|in:${typeValues}`,
  title: "required|string|maxLength:150",
  description: "sometimes|string|maxLength:1000",
  startsAt: "required|string",
  endsAt: "required|string",
  timezone: "required|string",
  "location.name": "required|string",
  "director.name": "required|string",
  "director.memberId": "sometimes|string",
  "preacher.name": "sometimes|string",
  "preacher.memberId": "sometimes|string",
  teams: "array",
  "teams.*.departmentId": "required|string",
  "teams.*.departmentName": "required|string",
  "teams.*.participants": "required|array",
  "teams.*.participants.*.name": "required|string",
  "teams.*.participants.*.memberId": "sometimes|string",
  visibility: `required|string|in:${visibilityValues}`,
}
