import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test"
import {
  GloriaAssistanceClient,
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

const client = () =>
  new GloriaAssistanceClient(
    "https://assistance.test/v1/extractions",
    "token",
    "deepseek",
    "deepseek-flash",
    "high"
  )

describe("GloriaAssistanceClient", () => {
  let fetchMock: ReturnType<typeof jest.spyOn>

  beforeEach(() => {
    fetchMock = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(JSON.stringify(responseBody), { status: 200 })
      )
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it("sends the exact contract with provider, model and reasoning effort", async () => {
    await client().generate(request)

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

  it("rejects a non-HTTPS endpoint without calling the network", async () => {
    const insecure = new GloriaAssistanceClient(
      "http://assistance.test/v1/extractions",
      "token",
      "deepseek",
      "deepseek-flash",
      "high"
    )

    await expect(insecure.generate(request)).rejects.toThrow("HTTPS")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("rejects a malformed endpoint without calling the network", async () => {
    const malformed = new GloriaAssistanceClient(
      "not a url",
      "token",
      "deepseek",
      "deepseek-flash",
      "high"
    )

    await expect(malformed.generate(request)).rejects.toThrow("HTTPS")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("fails fast when the provider configuration is missing", async () => {
    const unconfigured = new GloriaAssistanceClient(
      "https://assistance.test/v1/extractions",
      "token",
      "",
      "deepseek-flash",
      "high"
    )

    await expect(unconfigured.generate(request)).rejects.toThrow(
      "not configured"
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("rejects an HTTP error", async () => {
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 400 }))

    await expect(client().generate(request)).rejects.toThrow("HTTP 400")
  })

  it("rejects a response with an unknown status", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ status: "UNKNOWN" }), { status: 200 })
    )

    await expect(client().generate(request)).rejects.toThrow("invalid response")
  })

  it("rejects a response that is not valid JSON", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response("<!doctype html>", { status: 200 })
    )

    await expect(client().generate(request)).rejects.toThrow("invalid response")
  })
})
