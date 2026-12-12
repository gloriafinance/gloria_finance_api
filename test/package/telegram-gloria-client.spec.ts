import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test"
import { GCPAuthService } from "@/package/gcp/infrastructure/GCPAuth.service"
import {
  GloriaAssistanceClient,
  type GloriaAssistanceClientOptions,
  type GloriaAssistanceRequest,
} from "@/package/chatbot/services/GloriaAssistance.client"

const request: GloriaAssistanceRequest = {
  requestId: "session-1",
  operationType: "PURCHASE",
  lang: "pt-BR",
  country: "BR",
  description: "Compra de toner",
  financialConcepts: [
    { financialConceptId: "concept-1", name: "Compra operativa" },
  ],
  images: ["BASE64"],
}

const responseBody = {
  requestId: "session-1",
  operationType: "PURCHASE",
  status: "VALID",
  purchase: null,
  issues: [],
}

const options = (
  overrides: Partial<GloriaAssistanceClientOptions> = {}
): GloriaAssistanceClientOptions => ({
  endpoint: "https://assistance.test/v1/extractions",
  provider: "deepseek",
  model: "deepseek-flash",
  reasoningEffort: "high",
  ...overrides,
})

const identity = (token: string) =>
  ({ getToken: async () => token }) as unknown as GCPAuthService

describe("GloriaAssistanceClient", () => {
  let fetchMock: ReturnType<typeof jest.spyOn>
  let getInstance: ReturnType<typeof jest.spyOn>

  beforeEach(() => {
    getInstance = jest
      .spyOn(GCPAuthService, "getInstance")
      .mockReturnValue(identity("token"))
    fetchMock = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(JSON.stringify(responseBody), { status: 200 })
      )
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it("sends the exact contract with a GCP identity token", async () => {
    await new GloriaAssistanceClient(options()).generate(request)

    const [url, init] = fetchMock.mock.calls[0]!
    expect(String(url)).toBe("https://assistance.test/v1/extractions")
    expect(init!.headers).toMatchObject({
      "Content-Type": "application/json",
      Authorization: "Bearer token",
      "Idempotency-Key": "session-1",
    })
    expect(JSON.parse(String(init!.body))).toEqual({
      operationType: "PURCHASE",
      provider: "deepseek",
      model: "deepseek-flash",
      reasoningEffort: "high",
      lang: "pt-BR",
      country: "BR",
      description: "Compra de toner",
      financialConcepts: request.financialConcepts,
      images: ["BASE64"],
    })
  })

  it("requests the token for the endpoint origin by default", async () => {
    await new GloriaAssistanceClient(options()).generate(request)

    expect(getInstance).toHaveBeenCalledWith("https://assistance.test")
  })

  it("uses the configured audience when present", async () => {
    await new GloriaAssistanceClient(
      options({ audience: "https://assistance-audience.test" })
    ).generate(request)

    expect(getInstance).toHaveBeenCalledWith("https://assistance-audience.test")
  })

  it("rejects a non-HTTPS endpoint without calling GCP or the network", async () => {
    const client = new GloriaAssistanceClient(
      options({ endpoint: "http://assistance.test/v1/extractions" })
    )

    await expect(client.generate(request)).rejects.toThrow("HTTPS")
    expect(getInstance).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("rejects a malformed endpoint without calling GCP or the network", async () => {
    const client = new GloriaAssistanceClient(
      options({ endpoint: "not a url" })
    )

    await expect(client.generate(request)).rejects.toThrow("HTTPS")
    expect(getInstance).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("fails fast when the provider configuration is missing", async () => {
    const client = new GloriaAssistanceClient(options({ provider: "" }))

    await expect(client.generate(request)).rejects.toThrow("not configured")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("fails when the endpoint is not configured", async () => {
    const client = new GloriaAssistanceClient(options({ endpoint: "" }))

    await expect(client.generate(request)).rejects.toThrow("not configured")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("fails when the identity token is not available", async () => {
    getInstance.mockReturnValue(identity(""))
    const client = new GloriaAssistanceClient(options())

    await expect(client.generate(request)).rejects.toThrow("identity token")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("rejects an HTTP error", async () => {
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 400 }))

    await expect(
      new GloriaAssistanceClient(options()).generate(request)
    ).rejects.toThrow("HTTP 400")
  })

  it("rejects a response with an unknown status", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ status: "UNKNOWN" }), { status: 200 })
    )

    await expect(
      new GloriaAssistanceClient(options()).generate(request)
    ).rejects.toThrow("invalid response")
  })

  it("rejects a response that is not valid JSON", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response("<!doctype html>", { status: 200 })
    )

    await expect(
      new GloriaAssistanceClient(options()).generate(request)
    ).rejects.toThrow("invalid response")
  })
})
