import { z } from "zod"
import type {
  ServerRequest,
  ServerResponse,
  NextFunction,
} from "bun-platform-kit"
import { HttpStatus } from "@/Shared/domain"
import type { FinancialRecordRequest } from "@/Financial/domain/requests/FinancialRecord.request"

const identifier = z
  .string()
  .min(1)
  .refine((value) => value.trim() === value)
const fields = {
  financialConceptId: identifier,
  availabilityAccountId: identifier,
  date: z.string().refine((value) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000"))
      return false
    const date = new Date(value)
    return (
      Number.isFinite(date.getTime()) &&
      date.toISOString().slice(0, 10) === value
    )
  }),
  description: z.string().optional(),
  costCenterId: identifier.optional(),
}
const json = z.strictObject({
  ...fields,
  amount: z.number().finite().positive(),
})
// Compare the decimal value, not its formatting, against the double's
// round-trip representation. No new currency scale or rounding policy.
function decimalKey(value: string): string {
  const [mantissa = "", exponent = "0"] = value.split("e")
  const [units = "", fraction = ""] = mantissa.split(".")
  const digits = (units + fraction).replace(/^0+/, "")
  const significant = digits.replace(/0+$/, "")
  return (
    significant +
    ":" +
    (Number(exponent) - fraction.length + digits.length - significant.length)
  )
}
const multipart = z.strictObject({
  ...fields,
  amount: z
    .string()
    .regex(/^(0|[1-9]\d*)(\.\d+)?$/)
    .transform((literal, context) => {
      const amount = Number(literal)
      if (
        !Number.isFinite(amount) ||
        amount <= 0 ||
        decimalKey(literal) !== decimalKey(amount.toString())
      ) {
        context.addIssue({ code: "custom", message: "Invalid decimal amount" })
        return z.NEVER
      }
      return amount
    }),
})

const FinancialRecordValidator = (
  req: ServerRequest,
  res: ServerResponse,
  next: NextFunction
) => {
  const contentType = req.headers["content-type"]
  const mediaType =
    typeof contentType === "string"
      ? contentType.split(";")[0]?.trim().toLowerCase()
      : undefined
  if (mediaType !== "application/json" && mediaType !== "multipart/form-data") {
    return res
      .status(HttpStatus.UNSUPPORTED_MEDIA_TYPE)
      .send({ message: "Unsupported manual financial record content type" })
  }
  const parsed = (
    mediaType === "application/json" ? json : multipart
  ).safeParse(req.body)
  const files = req.files
  const invalidFiles =
    files !== undefined &&
    (mediaType !== "multipart/form-data" ||
      Object.keys(files).length !== 1 ||
      !Object.hasOwn(files, "file") ||
      !files.file ||
      Array.isArray(files.file))
  if (!parsed.success || invalidFiles) {
    return res
      .status(HttpStatus.UNPROCESSABLE_ENTITY)
      .send({ message: "Invalid manual financial record request" })
  }
  const request: FinancialRecordRequest = {
    ...parsed.data,
    date: new Date(parsed.data.date),
  }
  req.body = request
  next()
}

export default FinancialRecordValidator
