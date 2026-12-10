export type GloriaAssistanceRequest = {
  requestId: string
  operationType: "PURCHASE" | "INCOME" | "EXPENSE"
  lang: string
  country: string
  images: string[]
}

export type GloriaAssistanceResponse = {
  status: "VALID" | "INVALID" | "INCOMPLETE" | "REVIEW_REQUIRED"
  operationType: "PURCHASE" | "INCOME" | "EXPENSE"
  extraction: {
    purchase: {
      purchaseDate: string
      currency: string
      items: {
        name: string
        quantity: string
        price: string
        discount: string
        total: string
      }[]
    }
    charges: { description: string; amount: string }[]
    tax: string
    total: string
  }
}

// Example contract only. This client does not create a financial entry.
export class GloriaAssistanceClient {
  constructor(
    private readonly endpoint = process.env.GLORIA_ASSISTANCE_URL,
    private readonly token = process.env.GLORIA_ASSISTANCE_TOKEN
  ) {}

  async generate(
    request: GloriaAssistanceRequest
  ): Promise<GloriaAssistanceResponse> {
    if (!this.endpoint || !this.token)
      throw new Error("Gloria Assistance is not configured")

    const url = new URL(this.endpoint)
    if (url.protocol !== "https:" || url.username || url.password)
      throw new Error("Gloria Assistance requires a valid HTTPS endpoint")

    let response: Response
    try {
      response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + this.token,
          "Idempotency-Key": request.requestId,
        },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(60_000),
      })
    } catch {
      throw new Error("Gloria Assistance request failed")
    }

    if (!response.ok)
      throw new Error("Gloria Assistance HTTP " + response.status)
    const data = (await response.json()) as GloriaAssistanceResponse

    return data
  }
}
