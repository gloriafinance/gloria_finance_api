import type {
  NextFunction,
  ServerRequest,
  ServerResponse,
} from "bun-platform-kit"
import { HttpStatus } from "@/Shared/domain"
import type { CashFlowFilters, CashFlowGroupBy } from "@/Reports/domain"

export type CashFlowQuery = Omit<CashFlowFilters, "churchId"> & {
  churchId?: unknown
}

const DAY_IN_MS = 24 * 60 * 60 * 1000
const ACCOUNT_TYPES = ["BANK", "CASH", "WALLET", "INVESTMENT"] as const

const sendValidationError = (
  res: ServerResponse,
  field: string,
  message: string,
  rule = "invalid"
) =>
  res.status(HttpStatus.UNPROCESSABLE_ENTITY).send({
    [field]: {
      message,
      rule,
    },
  })

const parseDateBoundary = (
  value: unknown,
  boundary: "start" | "end"
): Date | undefined => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return undefined
  }
  const date = new Date(`${value}T00:00:00.000Z`)
  if (
    Number.isNaN(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value
  ) {
    return undefined
  }
  if (boundary === "end") date.setUTCHours(23, 59, 59, 999)
  return date
}

const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value === "boolean") {
    return value
  }

  if (typeof value !== "string") {
    return undefined
  }

  const normalized = value.trim().toLowerCase()

  if (["true", "1", "yes"].includes(normalized)) {
    return true
  }

  if (["false", "0", "no"].includes(normalized)) {
    return false
  }

  return undefined
}

const parsePositiveInteger = (value: unknown): number | undefined => {
  if (value === undefined || value === null || value === "") {
    return undefined
  }

  const parsed = Number(value)

  if (!Number.isInteger(parsed) || parsed <= 0) {
    return undefined
  }

  return parsed
}

const parseOptionalString = (value: unknown): string | undefined => {
  if (typeof value !== "string") {
    return undefined
  }

  const normalized = value.trim()
  return normalized.length > 0 ? normalized : undefined
}

const resolveGroupBy = (
  startDate: Date,
  endDate: Date,
  rawValue: unknown
): CashFlowGroupBy => {
  const requested = parseOptionalString(rawValue)

  if (requested === "day" || requested === "week" || requested === "month") {
    return requested
  }

  const diffDays =
    Math.floor((endDate.getTime() - startDate.getTime()) / DAY_IN_MS) + 1

  if (diffDays <= 45) {
    return "day"
  }

  if (diffDays <= 180) {
    return "week"
  }

  return "month"
}

const normalizeCommonQuery = (
  query: Record<string, unknown>
): CashFlowQuery | { field: string; message: string; rule?: string } => {
  const startDate = parseDateBoundary(query.startDate, "start")
  if (!startDate) {
    return {
      field: "startDate",
      message:
        "startDate es obligatorio y debe ser una fecha válida YYYY-MM-DD.",
      rule: "required_date",
    }
  }

  const endDate = parseDateBoundary(query.endDate, "end")
  if (!endDate) {
    return {
      field: "endDate",
      message: "endDate es obligatorio y debe ser una fecha válida YYYY-MM-DD.",
      rule: "required_date",
    }
  }

  if (startDate.getTime() > endDate.getTime()) {
    return {
      field: "dateRange",
      message: "startDate no puede ser mayor que endDate.",
      rule: "range_order",
    }
  }

  if (
    query.groupBy !== undefined &&
    (typeof query.groupBy !== "string" ||
      !["day", "week", "month"].includes(query.groupBy))
  ) {
    return {
      field: "groupBy",
      message: "groupBy debe ser day, week o month.",
      rule: "in",
    }
  }

  if (
    query.method !== undefined &&
    !ACCOUNT_TYPES.includes(
      String(query.method).trim() as (typeof ACCOUNT_TYPES)[number]
    )
  ) {
    return {
      field: "method",
      message: "method debe ser BANK, CASH, WALLET o INVESTMENT.",
      rule: "in",
    }
  }

  const symbol = query.symbol
  if (typeof symbol !== "string" || !symbol || symbol.trim() !== symbol) {
    return {
      field: "symbol",
      message: "symbol es obligatorio y debe ser una moneda válida.",
      rule: "required",
    }
  }

  const includeProjection =
    query.includeProjection === undefined
      ? false
      : parseBoolean(query.includeProjection)

  if (
    query.includeProjection !== undefined &&
    includeProjection === undefined
  ) {
    return {
      field: "includeProjection",
      message: "includeProjection debe ser booleano.",
      rule: "boolean",
    }
  }

  const projectionBuckets = parsePositiveInteger(query.projectionBuckets)
  if (
    query.projectionBuckets !== undefined &&
    projectionBuckets === undefined
  ) {
    return {
      field: "projectionBuckets",
      message: "projectionBuckets debe ser un entero mayor a 0.",
      rule: "integer",
    }
  }

  const availabilityAccountId = Array.isArray(query.availabilityAccountId)
    ? query.availabilityAccountId.map(String)
    : parseOptionalString(query.availabilityAccountId)

  return {
    churchId: query.churchId,
    startDate,
    endDate,
    groupBy: resolveGroupBy(startDate, endDate, query.groupBy),
    symbol,
    method: parseOptionalString(query.method),
    availabilityAccountId,
    costCenterId: parseOptionalString(query.costCenterId),
    includeProjection,
    projectionBuckets,
  }
}

export const CashFlowQueryValidator = async (
  req: ServerRequest,
  res: ServerResponse,
  next: NextFunction
) => {
  const normalized = normalizeCommonQuery(
    (req.query ?? {}) as Record<string, unknown>
  )

  if ("field" in normalized) {
    return sendValidationError(
      res,
      normalized.field,
      normalized.message,
      normalized.rule
    )
  }

  req.query = normalized as unknown as typeof req.query
  next()
}

export const CashFlowBucketDetailsValidator = async (
  req: ServerRequest,
  res: ServerResponse,
  next: NextFunction
) => {
  const normalized = normalizeCommonQuery(
    (req.query ?? {}) as Record<string, unknown>
  )

  if ("field" in normalized) {
    return sendValidationError(
      res,
      normalized.field,
      normalized.message,
      normalized.rule
    )
  }

  req.query = normalized as unknown as typeof req.query

  next()
}

export const CashFlowExportQueryValidator = async (
  req: ServerRequest,
  res: ServerResponse,
  next: NextFunction
) => {
  const normalized = normalizeCommonQuery(
    (req.query ?? {}) as Record<string, unknown>
  )

  if ("field" in normalized) {
    return sendValidationError(
      res,
      normalized.field,
      normalized.message,
      normalized.rule
    )
  }

  const format = parseOptionalString(req.query?.format)

  if (format !== "csv" && format !== "pdf") {
    return sendValidationError(
      res,
      "format",
      "format debe ser csv o pdf.",
      "in"
    )
  }

  req.query = {
    ...normalized,
    format,
  } as unknown as typeof req.query

  next()
}
