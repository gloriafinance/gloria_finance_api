import { Logger } from "@/Shared/adapter"
import { HttpStatus } from "@/Shared/domain"
import { Validator } from "node-input-validator"
import type { NextFunction, ServerResponse } from "bun-platform-kit"

const logger = Logger("ListChurchDepartmentsValidator")

export const ListChurchDepartmentsValidator = async (
  req: Request,
  res: ServerResponse,
  next: NextFunction
): Promise<void> => {
  const payload = (req as any).query as any

  logger.info("Validating list church departments query", payload)

  const rules = {
    page: "required|integer|min:1",
    perPage: "required|integer|min:1|max:100",
    search: "sometimes|string",
    isActive: "sometimes|string|in:true,false",
  }

  const v = new Validator(payload, rules)
  const matched = await v.check()

  if (!matched) {
    res.status(HttpStatus.UNPROCESSABLE_ENTITY).send(v.errors)
    return
  }

  next()
}
