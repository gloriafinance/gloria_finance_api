import { GCPAuthService } from "@/package/gcp/infrastructure/GCPAuth.service"
import type { AssistanceCountry, AssistanceLocale } from "./AssistanceContract"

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

export type GloriaAssistanceTokenProvider = (
  audience: string
) => Promise<string>

export type GloriaAssistanceClientOptions = {
  endpoint?: string
  provider?: string
  model?: string
  reasoningEffort?: string
  /** Audience of the Google identity token. Defaults to the endpoint origin. */
  audience?: string
  tokenProvider?: GloriaAssistanceTokenProvider
}

const STATUSES: readonly GloriaAssistanceStatus[] = [
  "VALID",
  "INVALID",
  "INCOMPLETE",
  "REVIEW_REQUIRED",
]

const defaultTokenProvider: GloriaAssistanceTokenProvider = (audience) =>
  GCPAuthService.getInstance(audience).getToken()

export class GloriaAssistanceClient {
  private readonly endpoint?: string
  private readonly provider?: string
  private readonly model?: string
  private readonly reasoningEffort?: string
  private readonly audience?: string
  private readonly tokenProvider: GloriaAssistanceTokenProvider

  constructor(options: GloriaAssistanceClientOptions = {}) {
    this.endpoint = options.endpoint ?? process.env.GLORIA_ASSISTANCE_URL
    this.provider = options.provider ?? process.env.GLORIA_ASSISTANCE_PROVIDER
    this.model = options.model ?? process.env.GLORIA_ASSISTANCE_MODEL
    this.reasoningEffort =
      options.reasoningEffort ?? process.env.GLORIA_ASSISTANCE_REASONING_EFFORT
    this.audience = options.audience ?? process.env.GLORIA_ASSISTANCE_AUDIENCE
    this.tokenProvider = options.tokenProvider ?? defaultTokenProvider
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

    let url: URL
    try {
      url = new URL(endpoint)
    } catch {
      throw new Error("Gloria Assistance requires a valid HTTPS endpoint")
    }
    if (url.protocol !== "https:" || url.username || url.password)
      throw new Error("Gloria Assistance requires a valid HTTPS endpoint")

    const audience = this.audience?.trim() || url.origin
    const token = await this.tokenProvider(audience)
    if (!token)
      throw new Error("Gloria Assistance identity token is not available")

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
    } catch {
      throw new Error("Gloria Assistance request failed")
    }

    if (!response.ok)
      throw new Error("Gloria Assistance HTTP " + response.status)
    return this.parseResponse(response)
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
