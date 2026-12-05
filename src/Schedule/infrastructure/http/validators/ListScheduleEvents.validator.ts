import { Logger } from "@/Shared/adapter/CustomLogger"
import { HttpStatus } from "@/Shared/domain"
import {
  ScheduleEventStatus,
  ScheduleEventType,
  ScheduleEventVisibility,
} from "@/Schedule/domain"
import { Validator } from "node-input-validator"
import type { NextFunction, ServerResponse } from "bun-platform-kit"

const logger = Logger("ListScheduleEventsValidator")

const typeValues = Object.values(ScheduleEventType).join(",")
const visibilityValues = Object.values(ScheduleEventVisibility).join(",")
const statusValues = Object.values(ScheduleEventStatus).join(",")

export const ListScheduleEventsValidator = async (
  req: Request,
  res: ServerResponse,
  next: NextFunction
): Promise<void> => {
  const payload = (req as any).query as any

  logger.info("Validating list schedule events query", payload)

  const rules = {
    page: "required|integer|min:1",
    perPage: "required|integer|min:1|max:100",
    type: `sometimes|string|in:${typeValues}`,
    visibility: `sometimes|string|in:${visibilityValues}`,
    status: `sometimes|string|in:${statusValues}`,
    from: "sometimes|string",
    to: "sometimes|string",
  }

  const v = new Validator(payload, rules)
  const matched = await v.check()

  if (!matched) {
    res.status(HttpStatus.UNPROCESSABLE_ENTITY).send(v.errors)
    return
  }

  next()
}
