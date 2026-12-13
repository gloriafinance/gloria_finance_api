import { Logger } from "@/Shared/adapter"
import { GCPAuthService } from "@/package/gcp/infrastructure/GCPAuth.service"
import type { AssistanceCountry, AssistanceLocale } from "./AssistanceContract"
import { logErrorMessage } from "./TelegramLogContext"

export type GloriaAssistanceFinancialConcept = {
  financialConceptId: string
  name: string
}

export type GloriaAssistanceRequest = {
  requestId: string
  operationType: "PURCHASE"
  lang: AssistanceLocale
  country: AssistanceCountry
  description: string
  financialConcepts: GloriaAssistanceFinancialConcept[]
  images: string[]
}

export type GloriaAssistanceStatus =
  "VALID" | "INVALID" | "INCOMPLETE" | "REVIEW_REQUIRED"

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

export type GloriaAssistanceResponse = {
  requestId: string
  operationType: "PURCHASE"
  status: GloriaAssistanceStatus
  purchase: GloriaAssistancePurchase | null
  issues: GloriaAssistanceIssue[]
}

export type GloriaAssistanceClientOptions = {
  endpoint?: string
  provider?: string
  model?: string
  reasoningEffort?: string
}

const STATUSES: readonly GloriaAssistanceStatus[] = [
  "VALID",
  "INVALID",
  "INCOMPLETE",
  "REVIEW_REQUIRED",
]

export class GloriaAssistanceClient {
  private readonly logger = Logger(GloriaAssistanceClient.name)
  private readonly endpoint?: string
  private readonly provider?: string
  private readonly model?: string
  private readonly reasoningEffort?: string

  constructor(options: GloriaAssistanceClientOptions = {}) {
    this.endpoint = options.endpoint ?? process.env.GLORIA_ASSISTANCE_URL
    this.provider = options.provider ?? process.env.GLORIA_ASSISTANCE_PROVIDER
    this.model = options.model ?? process.env.GLORIA_ASSISTANCE_MODEL
    this.reasoningEffort =
      options.reasoningEffort ?? process.env.GLORIA_ASSISTANCE_REASONING_EFFORT
  }

  async generate(
    request: GloriaAssistanceRequest
  ): Promise<GloriaAssistanceResponse> {
    const { endpoint, provider, model, reasoningEffort } = this
    if (!endpoint) throw new Error("Gloria Assistance is not configured")
    if (!provider || !model || !reasoningEffort)
      throw new Error(
        "Gloria Assistance provider/model/reasoning effort is not configured"
      )

    const base = endpoint.trim().replace(/\/+$/, "")
    let url: URL
    try {
      url = new URL(base + "/v1/extractions")
    } catch {
      throw new Error("Gloria Assistance requires a valid HTTPS endpoint")
    }
    if (url.protocol !== "https:" || url.username || url.password)
      throw new Error("Gloria Assistance requires a valid HTTPS endpoint")

    const startedAt = Date.now()
    this.logger.debug("gloria_assistance.request_started", {
      requestId: request.requestId,
      endpoint: base,
      provider,
      model,
      reasoningEffort,
      lang: request.lang,
      country: request.country,
      financialConcepts: request.financialConcepts.length,
      images: request.images.length,
    })
    this.logger.debug("gloria_assistance.request_body", {
      requestId: request.requestId,
      operationType: request.operationType,
      provider,
      model,
      reasoningEffort,
      lang: request.lang,
      country: request.country,
      descriptionLength: request.description.length,
      financialConcepts: request.financialConcepts,
      images: request.images.length,
    })

    let token: string
    try {
      token = await GCPAuthService.getInstance(base).getToken()
    } catch (error) {
      this.logger.error("gloria_assistance.auth_failed", {
        requestId: request.requestId,
        error: logErrorMessage(error),
      })
      throw error
    }
    if (!token) {
      this.logger.error("gloria_assistance.auth_failed", {
        requestId: request.requestId,
        error: "empty identity token",
      })
      throw new Error("Gloria Assistance identity token is not available")
    }

    let response: Response
    try {
      response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + token,
          "Idempotency-Key": request.requestId,
        },
        body: JSON.stringify({
          operationType: request.operationType,
          provider,
          model,
          reasoningEffort,
          lang: request.lang,
          country: request.country,
          description: request.description,
          financialConcepts: request.financialConcepts,
          images: request.images,
        }),
        signal: AbortSignal.timeout(60_000),
      })
    } catch (error) {
      this.logger.error("gloria_assistance.request_failed", {
        requestId: request.requestId,
        reason: "network",
        durationMs: Date.now() - startedAt,
        error: logErrorMessage(error),
      })
      throw new Error("Gloria Assistance request failed")
    }

    if (!response.ok) {
      this.logger.error("gloria_assistance.request_failed", {
        requestId: request.requestId,
        httpStatus: response.status,
        durationMs: Date.now() - startedAt,
      })
      throw new Error("Gloria Assistance HTTP " + response.status)
    }

    try {
      const data = await this.parseResponse(response)
      this.logger.info("gloria_assistance.request_completed", {
        requestId: request.requestId,
        httpStatus: response.status,
        status: data.status,
        issues: data.issues.length,
        durationMs: Date.now() - startedAt,
      })
      return data
    } catch (error) {
      this.logger.error("gloria_assistance.invalid_response", {
        requestId: request.requestId,
        httpStatus: response.status,
        durationMs: Date.now() - startedAt,
        error: logErrorMessage(error),
      })
      throw error
    }
  }

  private async parseResponse(
    response: Response
  ): Promise<GloriaAssistanceResponse> {
    let data: unknown
    try {
      data = await response.json()
    } catch {
      throw new Error("Gloria Assistance invalid response")
    }
    if (!data || typeof data !== "object")
      throw new Error("Gloria Assistance invalid response")
    const status = (data as { status?: unknown }).status
    if (!STATUSES.includes(status as GloriaAssistanceStatus))
      throw new Error("Gloria Assistance invalid response")
    return data as GloriaAssistanceResponse
  }
}
