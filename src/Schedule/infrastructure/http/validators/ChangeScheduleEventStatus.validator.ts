import { Logger } from "@/Shared/adapter/CustomLogger"
import { HttpStatus } from "@/Shared/domain"
import { ScheduleEventStatus } from "@/Schedule/domain"
import { Validator } from "node-input-validator"
import type { NextFunction, ServerResponse } from "bun-platform-kit"

const logger = Logger("ChangeScheduleEventStatusValidator")

const statusValues = Object.values(ScheduleEventStatus).join(",")

export const ChangeScheduleEventStatusValidator = async (
  req: Request,
  res: ServerResponse,
  next: NextFunction
): Promise<void> => {
  const payload = req.body as any

  logger.info("Validating schedule event status payload", payload)

  const rules = {
    status: `required|string|in:${statusValues}`,
  }

  const v = new Validator(payload, rules)
  const matched = await v.check()

  if (!matched) {
    res.status(HttpStatus.UNPROCESSABLE_ENTITY).send(v.errors)
    return
  }

  next()
}
