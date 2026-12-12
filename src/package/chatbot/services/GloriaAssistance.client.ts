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

const STATUSES: readonly GloriaAssistanceStatus[] = [
  "VALID",
  "INVALID",
  "INCOMPLETE",
  "REVIEW_REQUIRED",
]

export class GloriaAssistanceClient {
  constructor(
    private readonly endpoint = process.env.GLORIA_ASSISTANCE_URL,
    private readonly token = process.env.GLORIA_ASSISTANCE_TOKEN,
    private readonly provider = process.env.GLORIA_ASSISTANCE_PROVIDER,
    private readonly model = process.env.GLORIA_ASSISTANCE_MODEL,
    private readonly reasoningEffort = process.env
      .GLORIA_ASSISTANCE_REASONING_EFFORT
  ) {}

  async generate(
    request: GloriaAssistanceRequest
  ): Promise<GloriaAssistanceResponse> {
    const { endpoint, token, provider, model, reasoningEffort } = this
    if (!endpoint || !token)
      throw new Error("Gloria Assistance is not configured")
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
