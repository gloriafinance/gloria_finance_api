import { Logger } from "@/Shared/adapter"
import { GCPAuthService } from "@/package/gcp/infrastructure/GCPAuth.service"
import {
  ASSISTANCE_CLASSIFICATION_STATUSES,
  ASSISTANCE_EXTRACTION_STATUSES,
  isAssistanceErrorResponse,
  incomeModeFromImages,
  isNonEmptyString,
  isRecord,
  type AssistanceClassificationStatus,
  type AssistanceCountry,
  type AssistanceExtractionStatus,
  type AssistanceIncomeMode,
  type AssistanceLocale,
  type AssistanceOperationType,
  type GloriaAssistanceErrorResponse,
} from "./AssistanceContract"
import { logErrorMessage } from "./TelegramLogContext"

export type GloriaAssistanceFinancialConcept = {
  financialConceptId: string
  name: string
  description?: string
}

export type GloriaAssistanceFinancialConceptResult = {
  financialConceptId: string | null
  status: AssistanceClassificationStatus
}

export type GloriaAssistanceRequest = {
  requestId: string
  correlationId: string
  operationType: AssistanceOperationType
  lang: AssistanceLocale
  country: AssistanceCountry
  description: string
  financialConcepts: GloriaAssistanceFinancialConcept[]
  images: string[]
}

export type GloriaAssistanceStatus = AssistanceExtractionStatus

export type GloriaAssistancePurchaseItem = {
  name: string | null
  quantity: string
  price: string
  total: string
}

export type GloriaAssistancePurchase = {
  purchaseDate: string | null
  currency: string | null
  total: string
  tax: string
  items: GloriaAssistancePurchaseItem[]
}

export type GloriaAssistanceIssue = {
  code: string
  field: string
  message: string
}

export type GloriaAssistanceResponseBase = {
  requestId: string
  operationType: AssistanceOperationType
  status: GloriaAssistanceStatus
  issues: GloriaAssistanceIssue[]
  financialConcept: GloriaAssistanceFinancialConceptResult
}

export type GloriaAssistancePurchaseResponse = GloriaAssistanceResponseBase & {
  operationType: "PURCHASE"
  purchase: GloriaAssistancePurchase | null
}

export type GloriaAssistanceExpense = {
  date: string | null
  currency: string | null
  amount: string | null
}

export type GloriaAssistanceExpenseResponse = GloriaAssistanceResponseBase & {
  operationType: "EXPENSE"
  expense: GloriaAssistanceExpense | null
}

export type GloriaAssistanceIncome = {
  date: string | null
  amount: string | null
}

export type GloriaAssistanceIncomeCashResponse =
  GloriaAssistanceResponseBase & {
    operationType: "INCOME"
    income?: never
  }

export type GloriaAssistanceIncomeBankResponse =
  GloriaAssistanceResponseBase & {
    operationType: "INCOME"
    income: GloriaAssistanceIncome | null
  }

export type GloriaAssistanceIncomeResponse =
  GloriaAssistanceIncomeCashResponse | GloriaAssistanceIncomeBankResponse

export type GloriaAssistanceResponse =
  | GloriaAssistancePurchaseResponse
  | GloriaAssistanceExpenseResponse
  | GloriaAssistanceIncomeResponse

export type GloriaAssistanceErrorCategory =
  | "configuration"
  | "authentication"
  | "timeout"
  | "connection"
  | "invalid_error_response"
  | "assistance_error"
  | "invalid_success_response"

export class GloriaAssistanceError extends Error {
  readonly httpStatus?: number
  readonly assistanceCode?: string
  readonly assistanceMessage?: string
  readonly assistanceRequestId?: string
  readonly field?: string | null
  readonly imageIndex?: number | null
  readonly retryable: boolean
  readonly erpRequestId: string
  readonly correlationId: string
  readonly category: GloriaAssistanceErrorCategory
  override readonly cause?: unknown

  constructor(params: {
    message: string
    erpRequestId: string
    correlationId: string
    category: GloriaAssistanceErrorCategory
    retryable: boolean
    httpStatus?: number
    assistance?: GloriaAssistanceErrorResponse
    cause?: unknown
  }) {
    super(params.message)
    this.name = "GloriaAssistanceError"
    this.erpRequestId = params.erpRequestId
    this.correlationId = params.correlationId
    this.category = params.category
    this.retryable = params.retryable
    this.httpStatus = params.httpStatus
    this.cause = params.cause
    if (params.assistance) {
      this.assistanceCode = params.assistance.error.code
      this.assistanceMessage = params.assistance.error.message
      this.assistanceRequestId = params.assistance.requestId
      this.field = params.assistance.error.field
      this.imageIndex = params.assistance.error.imageIndex
    }
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export type GloriaAssistanceClientOptions = {
  endpoint?: string
  provider?: string
  model?: string
  reasoningEffort?: string
  timeoutMs?: number
}

const DECIMAL_PATTERN = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const CURRENCY_PATTERN = /^[A-Z]{3}$/
const ASSISTANCE_TIMEOUT_MS = 210_000

function isStringOrNull(value: unknown): value is string | null {
  return typeof value === "string" || value === null
}

function isDecimal(value: unknown): value is string {
  return typeof value === "string" && DECIMAL_PATTERN.test(value)
}

function isIssue(value: unknown): value is GloriaAssistanceIssue {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["code", "field", "message"]) &&
    isNonEmptyString(value.code) &&
    typeof value.field === "string" &&
    isNonEmptyString(value.message)
  )
}

function isPurchaseItem(value: unknown): value is GloriaAssistancePurchaseItem {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["name", "quantity", "price", "total"]) &&
    isStringOrNull(value.name) &&
    isDecimal(value.quantity) &&
    isDecimal(value.price) &&
    isDecimal(value.total)
  )
}

function isPurchase(value: unknown): value is GloriaAssistancePurchase {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["purchaseDate", "currency", "total", "tax", "items"]) &&
    isStringOrNull(value.purchaseDate) &&
    (value.purchaseDate === null || DATE_PATTERN.test(value.purchaseDate)) &&
    isStringOrNull(value.currency) &&
    isDecimal(value.total) &&
    isDecimal(value.tax) &&
    Array.isArray(value.items) &&
    value.items.every(isPurchaseItem)
  )
}

function isValidDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false
  const [year, month, day] = value.split("-").map(Number)
  const date = new Date(Date.UTC(year!, month! - 1, day!))
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month! - 1 &&
    date.getUTCDate() === day
  )
}

function isPositiveDecimal(value: unknown): value is string {
  return (
    isDecimal(value) &&
    !value.startsWith("-") &&
    value.replace(".", "").replace(/^0+/, "").length > 0
  )
}

function isExpense(value: unknown): value is GloriaAssistanceExpense {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["date", "currency", "amount"]) &&
    isStringOrNull(value.date) &&
    (value.date === null || isValidDate(value.date)) &&
    isStringOrNull(value.currency) &&
    (value.currency === null || CURRENCY_PATTERN.test(value.currency)) &&
    (value.amount === null ||
      (typeof value.amount === "string" &&
        value.amount.length <= 64 &&
        isDecimal(value.amount)))
  )
}

function isIncome(value: unknown): value is GloriaAssistanceIncome {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["date", "amount"]) &&
    isStringOrNull(value.date) &&
    (value.date === null || isValidDate(value.date)) &&
    (value.amount === null ||
      (typeof value.amount === "string" &&
        value.amount.length <= 64 &&
        isDecimal(value.amount)))
  )
}

function isFinancialConceptResult(
  value: unknown
): value is GloriaAssistanceFinancialConceptResult {
  if (!isRecord(value)) return false
  if (!hasOnlyKeys(value, ["financialConceptId", "status"])) return false
  if (
    !ASSISTANCE_CLASSIFICATION_STATUSES.includes(
      value.status as AssistanceClassificationStatus
    )
  ) {
    return false
  }
  return (
    (typeof value.financialConceptId === "string" &&
      value.financialConceptId.trim().length > 0 &&
      value.status === "MATCHED") ||
    (value.financialConceptId === null && value.status !== "MATCHED")
  )
}

export function validateGloriaAssistanceResponse(
  value: unknown,
  operationType: "PURCHASE",
  requestedConceptIds?: readonly string[]
): GloriaAssistancePurchaseResponse
export function validateGloriaAssistanceResponse(
  value: unknown,
  operationType: "EXPENSE",
  requestedConceptIds?: readonly string[]
): GloriaAssistanceExpenseResponse
export function validateGloriaAssistanceResponse(
  value: unknown,
  operationType: "INCOME",
  requestedConceptIds: readonly string[] | undefined,
  expectedIncomeMode: AssistanceIncomeMode
): GloriaAssistanceIncomeResponse
export function validateGloriaAssistanceResponse(
  value: unknown,
  operationType: "PURCHASE" | "EXPENSE",
  requestedConceptIds?: readonly string[]
): GloriaAssistancePurchaseResponse | GloriaAssistanceExpenseResponse
export function validateGloriaAssistanceResponse(
  value: unknown,
  operationType: AssistanceOperationType,
  requestedConceptIds?: readonly string[],
  expectedIncomeMode?: AssistanceIncomeMode
): GloriaAssistanceResponse {
  if (!isRecord(value)) throw new Error("Gloria Assistance invalid response")
  const responseKeys =
    operationType === "PURCHASE"
      ? [
          "requestId",
          "operationType",
          "status",
          "purchase",
          "issues",
          "financialConcept",
        ]
      : operationType === "EXPENSE"
        ? [
            "requestId",
            "operationType",
            "status",
            "expense",
            "issues",
            "financialConcept",
          ]
        : [
            "requestId",
            "operationType",
            "status",
            "income",
            "issues",
            "financialConcept",
          ]
  if (!hasOnlyKeys(value, responseKeys)) {
    throw new Error("Gloria Assistance invalid response")
  }
  if (!isNonEmptyString(value.requestId))
    throw new Error("Gloria Assistance invalid response")
  if (value.operationType !== operationType)
    throw new Error("Gloria Assistance invalid response")
  if (
    !ASSISTANCE_EXTRACTION_STATUSES.includes(
      value.status as AssistanceExtractionStatus
    )
  ) {
    throw new Error("Gloria Assistance invalid response")
  }
  if (!Array.isArray(value.issues) || !value.issues.every(isIssue))
    throw new Error("Gloria Assistance invalid response")
  if (!isFinancialConceptResult(value.financialConcept))
    throw new Error("Gloria Assistance invalid response")

  if (
    value.status === "VALID" &&
    value.financialConcept.status === "NOT_EVALUATED"
  ) {
    throw new Error("Gloria Assistance invalid response")
  }
  if (
    value.status !== "VALID" &&
    value.financialConcept.status !== "NOT_EVALUATED"
  ) {
    throw new Error("Gloria Assistance invalid response")
  }
  if (
    value.financialConcept.status === "MATCHED" &&
    requestedConceptIds !== undefined &&
    (typeof value.financialConcept.financialConceptId !== "string" ||
      !requestedConceptIds.includes(value.financialConcept.financialConceptId))
  ) {
    throw new Error("Gloria Assistance financial concept is not in the catalog")
  }

  if (operationType === "PURCHASE") {
    if (value.purchase !== null && !isPurchase(value.purchase))
      throw new Error("Gloria Assistance invalid response")
    if (value.status === "VALID" && value.purchase === null)
      throw new Error("Gloria Assistance invalid response")
    if (
      value.status === "VALID" &&
      value.purchase !== null &&
      value.purchase.items.length === 0
    ) {
      throw new Error("Gloria Assistance invalid response")
    }
    return value as GloriaAssistancePurchaseResponse
  }

  if (operationType === "EXPENSE") {
    if (value.expense !== null && !isExpense(value.expense))
      throw new Error("Gloria Assistance invalid response")
    if (value.status === "VALID") {
      if (
        value.expense === null ||
        value.expense.date === null ||
        value.expense.currency === null ||
        value.expense.amount === null ||
        !isValidDate(value.expense.date) ||
        !CURRENCY_PATTERN.test(value.expense.currency) ||
        !isPositiveDecimal(value.expense.amount) ||
        value.issues.length !== 0
      ) {
        throw new Error("Gloria Assistance invalid response")
      }
    } else {
      if (value.issues.length === 0)
        throw new Error("Gloria Assistance invalid response")
      if (value.status === "INVALID" && value.expense !== null)
        throw new Error("Gloria Assistance invalid response")
      if (
        value.issues.some(
          (issue) =>
            ![
              "",
              "/expense/date",
              "/expense/currency",
              "/expense/amount",
            ].includes(issue.field)
        )
      ) {
        throw new Error("Gloria Assistance invalid response")
      }
    }

    return value as GloriaAssistanceExpenseResponse
  }

  if (expectedIncomeMode === undefined) {
    throw new Error("Gloria Assistance income modality is required")
  }
  const incomeMode = expectedIncomeMode
  const incomeResponseHasProperty = Object.hasOwn(value, "income")
  if (incomeMode === "CASH" && incomeResponseHasProperty) {
    throw new Error("Gloria Assistance income modality is invalid")
  }
  if (incomeMode === "BANK" && !incomeResponseHasProperty) {
    throw new Error("Gloria Assistance income modality is invalid")
  }

  if (incomeMode === "CASH") {
    if (value.status !== "VALID" || value.issues.length !== 0) {
      throw new Error("Gloria Assistance invalid response")
    }
    if (value.financialConcept.status === "NOT_EVALUATED") {
      throw new Error("Gloria Assistance invalid response")
    }
    return value as GloriaAssistanceIncomeCashResponse
  }

  const incomeValue = value.income
  if (incomeValue === undefined) {
    throw new Error("Gloria Assistance income modality is invalid")
  }
  if (incomeValue !== null && !isIncome(incomeValue)) {
    throw new Error("Gloria Assistance invalid response")
  }
  const income = incomeValue as GloriaAssistanceIncome | null
  if (value.status === "VALID") {
    if (
      !income ||
      income.date === null ||
      income.amount === null ||
      !isValidDate(income.date) ||
      !isPositiveDecimal(income.amount) ||
      value.issues.length !== 0
    ) {
      throw new Error("Gloria Assistance invalid response")
    }
  } else {
    if (value.issues.length === 0) {
      throw new Error("Gloria Assistance invalid response")
    }
    if (value.status === "INVALID" && income !== null) {
      throw new Error("Gloria Assistance invalid response")
    }
    if (value.status === "INCOMPLETE") {
      if (income !== null && income.date !== null && income.amount !== null) {
        throw new Error("Gloria Assistance invalid response")
      }
      if (
        income !== null &&
        income.amount !== null &&
        !isPositiveDecimal(income.amount)
      ) {
        throw new Error("Gloria Assistance invalid response")
      }
    }
    if (value.status === "REVIEW_REQUIRED") {
      if (
        income === null ||
        income.date === null ||
        income.amount === null ||
        !isValidDate(income.date) ||
        !isPositiveDecimal(income.amount)
      ) {
        throw new Error("Gloria Assistance invalid response")
      }
    }
    if (
      value.issues.some(
        (issue) => !["", "/income/date", "/income/amount"].includes(issue.field)
      )
    ) {
      throw new Error("Gloria Assistance invalid response")
    }
  }

  return value as GloriaAssistanceIncomeBankResponse
}

function hasOnlyKeys(
  value: Record<string, unknown>,
  keys: readonly string[]
): boolean {
  const allowed = new Set(keys)
  return Object.keys(value).every((key) => allowed.has(key))
}

export class GloriaAssistanceClient {
  private readonly logger = Logger(GloriaAssistanceClient.name)
  private readonly endpoint?: string
  private readonly provider?: string
  private readonly model?: string
  private readonly reasoningEffort?: string
  private readonly timeoutMs: number

  constructor(options: GloriaAssistanceClientOptions = {}) {
    this.endpoint = options.endpoint ?? process.env.GLORIA_ASSISTANCE_URL
    this.provider = options.provider ?? process.env.GLORIA_ASSISTANCE_PROVIDER
    this.model = options.model ?? process.env.GLORIA_ASSISTANCE_MODEL
    this.reasoningEffort =
      options.reasoningEffort ?? process.env.GLORIA_ASSISTANCE_REASONING_EFFORT
    this.timeoutMs = options.timeoutMs ?? ASSISTANCE_TIMEOUT_MS
  }

  async generate(
    request: GloriaAssistanceRequest
  ): Promise<GloriaAssistanceResponse> {
    const expectedIncomeMode =
      request.operationType === "INCOME"
        ? incomeModeFromImages(request.images)
        : undefined
    if (request.operationType === "INCOME" && !expectedIncomeMode) {
      throw new Error("Gloria Assistance INCOME requires zero or one image")
    }

    const { endpoint, provider, model, reasoningEffort } = this
    if (!endpoint) {
      throw this.error(
        request,
        "Gloria Assistance is not configured",
        "configuration"
      )
    }
    if (!provider || !model || !reasoningEffort) {
      throw this.error(
        request,
        "Gloria Assistance provider/model/reasoning effort is not configured",
        "configuration"
      )
    }

    const base = endpoint.trim().replace(/\/+$/, "")
    let url: URL
    try {
      url = new URL(base + "/v1/extractions")
    } catch (cause) {
      throw this.error(
        request,
        "Gloria Assistance requires a valid HTTPS endpoint",
        "configuration",
        cause
      )
    }
    if (url.protocol !== "https:" || url.username || url.password) {
      throw this.error(
        request,
        "Gloria Assistance requires a valid HTTPS endpoint",
        "configuration"
      )
    }

    const startedAt = Date.now()
    let token: string
    try {
      token = await GCPAuthService.getInstance(base).getToken()
    } catch (cause) {
      this.logger.error("gloria_assistance.auth_failed", {
        requestId: request.requestId,
        correlationId: request.correlationId,
        category: "authentication",
        durationMs: Date.now() - startedAt,
        error: logErrorMessage(cause),
      })
      throw this.error(
        request,
        "Gloria Assistance authentication failed",
        "authentication",
        cause
      )
    }
    if (!token) {
      throw this.error(
        request,
        "Gloria Assistance identity token is not available",
        "authentication"
      )
    }

    const payload = {
      operationType: request.operationType,
      provider,
      model,
      reasoningEffort,
      lang: request.lang,
      country: request.country,
      description: request.description,
      financialConcepts: request.financialConcepts,
      images: request.images,
    }

    this.logger.info("gloria_assistance.request_started", {
      requestId: request.requestId,
      correlationId: request.correlationId,
      operationType: request.operationType,
      concepts: request.financialConcepts.length,
      images: request.images.length,
      descriptionLength: request.description.length,
    })

    let response: Response
    try {
      response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + token,
          "Idempotency-Key": request.requestId,
          "X-Correlation-ID": request.correlationId,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    } catch (cause) {
      const category = this.isTimeout(cause) ? "timeout" : "connection"
      this.logger.error("gloria_assistance.request_failed", {
        requestId: request.requestId,
        correlationId: request.correlationId,
        category,
        durationMs: Date.now() - startedAt,
        error: logErrorMessage(cause),
      })
      // The remote outcome is unknown. Assistance does not currently promise
      // deduplication, so transport failures are deliberately not retried.
      throw this.error(
        request,
        category === "timeout"
          ? "Gloria Assistance request timed out"
          : "Gloria Assistance connection failed",
        category,
        cause
      )
    }

    if (!response.ok) {
      let body: unknown
      try {
        body = await this.readJson(response)
      } catch (cause) {
        body = undefined
        this.logger.warn("gloria_assistance.error_body_unreadable", {
          requestId: request.requestId,
          correlationId: request.correlationId,
          httpStatus: response.status,
          error: logErrorMessage(cause),
        })
      }
      const error = this.errorFromHttpResponse(request, response.status, body)
      this.logger.error("gloria_assistance.request_failed", {
        requestId: request.requestId,
        correlationId: request.correlationId,
        assistanceRequestId: error.assistanceRequestId,
        httpStatus: response.status,
        errorCode: error.assistanceCode,
        retryable: error.retryable,
        category: error.category,
        durationMs: Date.now() - startedAt,
      })
      throw error
    }

    try {
      const data = await this.readJson(response)
      const requestedConceptIds = request.financialConcepts.map(
        (concept) => concept.financialConceptId
      )
      let result: GloriaAssistanceResponse
      if (request.operationType === "INCOME") {
        if (expectedIncomeMode === undefined) {
          throw new Error("Gloria Assistance income modality is required")
        }
        result = validateGloriaAssistanceResponse(
          data,
          "INCOME",
          requestedConceptIds,
          expectedIncomeMode
        )
      } else {
        result = validateGloriaAssistanceResponse(
          data,
          request.operationType,
          requestedConceptIds
        )
      }
      this.logger.info("gloria_assistance.request_completed", {
        requestId: request.requestId,
        correlationId: request.correlationId,
        assistanceRequestId: result.requestId,
        httpStatus: response.status,
        status: result.status,
        issues: result.issues.length,
        durationMs: Date.now() - startedAt,
      })
      return result
    } catch (cause) {
      this.logger.error("gloria_assistance.invalid_response", {
        requestId: request.requestId,
        correlationId: request.correlationId,
        httpStatus: response.status,
        category: "invalid_success_response",
        durationMs: Date.now() - startedAt,
        error: logErrorMessage(cause),
      })
      throw this.error(
        request,
        logErrorMessage(cause),
        "invalid_success_response",
        cause,
        response.status
      )
    }
  }

  private async readJson(response: Response): Promise<unknown> {
    try {
      return await response.json()
    } catch (cause) {
      throw new Error("Gloria Assistance invalid response", {
        cause,
      })
    }
  }

  private errorFromHttpResponse(
    request: GloriaAssistanceRequest,
    httpStatus: number,
    body: unknown
  ): GloriaAssistanceError {
    if (!isAssistanceErrorResponse(body)) {
      return this.error(
        request,
        `Gloria Assistance returned HTTP ${httpStatus} without a valid error envelope`,
        "invalid_error_response",
        undefined,
        httpStatus
      )
    }
    return this.error(
      request,
      body.error.message,
      "assistance_error",
      undefined,
      httpStatus,
      body
    )
  }

  private error(
    request: GloriaAssistanceRequest,
    message: string,
    category: GloriaAssistanceErrorCategory,
    cause?: unknown,
    httpStatus?: number,
    assistance?: GloriaAssistanceErrorResponse
  ): GloriaAssistanceError {
    return new GloriaAssistanceError({
      message,
      erpRequestId: request.requestId,
      correlationId: request.correlationId,
      category,
      retryable: assistance?.error.retryable ?? false,
      httpStatus,
      assistance,
      cause,
    })
  }

  private isTimeout(error: unknown): boolean {
    return (
      error instanceof DOMException &&
      (error.name === "TimeoutError" || error.name === "AbortError")
    )
  }
}
