import type { TelegramAction } from "../types/TelegramFlow.type"

export type GloriaAssistanceRequest = {
  requestId: string
  action: TelegramAction
  churchId: string
  userId: string
  costCenterId?: string
  availabilityAccountId?: string
  financialConceptId?: string
  attachments: { mimeType: string; data: string }[]
}

export type GloriaAssistanceResponse = { payload: Record<string, unknown> }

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
    if (url.protocol !== "https:" || url.username || url.password) {
      throw new Error("Gloria Assistance requires a valid HTTPS endpoint")
    }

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
    if (
      !data?.payload ||
      typeof data.payload !== "object" ||
      Array.isArray(data.payload)
    ) {
      throw new Error("Invalid Gloria Assistance response")
    }
    return data
  }
}
