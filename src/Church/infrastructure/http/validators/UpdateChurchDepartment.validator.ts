import { Logger } from "@/Shared/adapter"
import { HttpStatus } from "@/Shared/domain"
import { Validator } from "node-input-validator"
import type { NextFunction, ServerResponse } from "bun-platform-kit"

const logger = Logger("UpdateChurchDepartmentValidator")

export const UpdateChurchDepartmentValidator = async (
  req: Request,
  res: ServerResponse,
  next: NextFunction
): Promise<void> => {
  const payload = req.body as any

  logger.info("Validating update church department payload", payload)

  const rules = {
    name: "required|string|maxLength:80",
    description: "sometimes|string|maxLength:500",
    isActive: "sometimes|boolean",
    leaders: "sometimes|array|maxLength:10",
    "leaders.*.memberId": "required|string",
    "leaders.*.role": "required|string|maxLength:60",
  }

  const v = new Validator(payload, rules)
  const matched = await v.check()

  if (!matched) {
    res.status(HttpStatus.UNPROCESSABLE_ENTITY).send(v.errors)
    return
  }

  next()
}
