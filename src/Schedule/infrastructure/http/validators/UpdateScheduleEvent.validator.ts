import { Logger } from "@/Shared/adapter/CustomLogger"
import { HttpStatus } from "@/Shared/domain"
import { scheduleEventRules } from "./scheduleEventRules"
import { Validator } from "node-input-validator"
import type { NextFunction, ServerResponse } from "bun-platform-kit"

const logger = Logger("UpdateScheduleEventValidator")

export const UpdateScheduleEventValidator = async (
  req: Request,
  res: ServerResponse,
  next: NextFunction
): Promise<void> => {
  const payload = req.body as any

  logger.info("Validating update schedule event payload", payload)

  const v = new Validator(payload, scheduleEventRules)
  const matched = await v.check()

  if (!matched) {
    res.status(HttpStatus.UNPROCESSABLE_ENTITY).send(v.errors)
    return
  }

  next()
}
