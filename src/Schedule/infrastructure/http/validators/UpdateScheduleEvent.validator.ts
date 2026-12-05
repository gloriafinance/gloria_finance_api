import { Logger } from "@/Shared/adapter/CustomLogger"
import { HttpStatus } from "@/Shared/domain"
import {
  ScheduleEventType,
  ScheduleEventVisibility,
} from "@/Schedule/domain"
import { Validator } from "node-input-validator"
import type { NextFunction, ServerResponse } from "bun-platform-kit"

const logger = Logger("UpdateScheduleEventValidator")

const typeValues = Object.values(ScheduleEventType).join(",")
const visibilityValues = Object.values(ScheduleEventVisibility).join(",")

export const UpdateScheduleEventValidator = async (
  req: Request,
  res: ServerResponse,
  next: NextFunction
): Promise<void> => {
  const payload = req.body as any

  logger.info("Validating update schedule event payload", payload)

  const rules = {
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
    teams: "required|array",
    "teams.*.departmentId": "required|string",
    "teams.*.departmentName": "required|string",
    "teams.*.participants": "required|array",
    "teams.*.participants.*.name": "required|string",
    "teams.*.participants.*.memberId": "sometimes|string",
    "teams.*.participants.*.role": "sometimes|string|maxLength:60",
    "teams.*.participants.*.confirmed": "sometimes|boolean",
    visibility: `required|string|in:${visibilityValues}`,
  }

  const v = new Validator(payload, rules)
  const matched = await v.check()

  if (!matched) {
    res.status(HttpStatus.UNPROCESSABLE_ENTITY).send(v.errors)
    return
  }

  next()
}
