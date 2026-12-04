import { Logger } from "@/Shared/adapter"
import { Validator } from "node-input-validator"
import { HttpStatus, hasCentPrecision } from "@/Shared/domain"
import { centPrecisionError } from "@/Shared/infrastructure/http/validators/centPrecision"

export default async (
  req: Request,
  res: ServerResponse,
  next: NextFunction
) => {
  const payload = req.body as any
  const logger = Logger("ValidatePayAccountReceivable")

  logger.info(`Validating  ${JSON.stringify(payload)}`)

  const rule = {
    accountReceivableId: "required|string",
    installmentId: "required|string",
    availabilityAccountId: "required|string",
    amount: "required|numeric",
  }

  const v = new Validator(payload, rule)

  const matched = await v.check()

  if (!matched) {
    return res.status(HttpStatus.UNPROCESSABLE_ENTITY).send(v.errors)
  }

  if (!hasCentPrecision(Number(payload.amount))) {
    return res
      .status(HttpStatus.UNPROCESSABLE_ENTITY)
      .send(centPrecisionError("amount"))
  }

  next()
}
