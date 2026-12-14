import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test"
import { GCPAuthService } from "@/package/gcp/infrastructure/GCPAuth.service"
import {
  GloriaAssistanceClient,
  GloriaAssistanceError,
  type GloriaAssistanceClientOptions,
  type GloriaAssistanceRequest,
} from "@/package/chatbot/services/GloriaAssistance.client"

const request: GloriaAssistanceRequest = {
  requestId: "erp-request-1",
  correlationId: "session-1",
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
  requestId: "assistance-request-1",
  operationType: "PURCHASE",
  status: "VALID",
  purchase: {
    purchaseDate: "2026-01-10",
    currency: "BRL",
    total: "10.00",
    tax: "0.00",
    items: [{ name: "Toner", quantity: "1", price: "10.00", total: "10.00" }],
  },
  issues: [],
  financialConcept: {
    financialConceptId: "concept-1",
    status: "MATCHED",
  },
}

const options = (
  overrides: Partial<GloriaAssistanceClientOptions> = {}
): GloriaAssistanceClientOptions => ({
  endpoint: "https://assistance.test",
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
      "Idempotency-Key": "erp-request-1",
      "X-Correlation-ID": "session-1",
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

  it("requests the identity token for the configured endpoint", async () => {
    await new GloriaAssistanceClient(options()).generate(request)

    expect(getInstance).toHaveBeenCalledWith("https://assistance.test")
  })

  it("rejects a non-HTTPS endpoint without calling GCP or the network", async () => {
    const client = new GloriaAssistanceClient(
      options({ endpoint: "http://assistance.test" })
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
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          requestId: "assistance-error-1",
          error: {
            code: "INVALID_INPUT",
            message: "invalid input",
            field: "description",
            imageIndex: null,
            retryable: false,
          },
        }),
        { status: 400 }
      )
    )

    const error = await new GloriaAssistanceClient(options())
      .generate(request)
      .catch((value) => value)
    expect(error.name).toBe("GloriaAssistanceError")
    expect(error.httpStatus).toBe(400)
    expect(error.assistanceCode).toBe("INVALID_INPUT")
    expect(error.assistanceRequestId).toBe("assistance-error-1")
    expect(error.retryable).toBe(false)
    expect(error.erpRequestId).toBe("erp-request-1")
    expect(error.correlationId).toBe("session-1")
  })

  it("keeps the retryable flag from Assistance for 503 and 504", async () => {
    for (const [status, code] of [
      [503, "AI_PROVIDER_UNAVAILABLE"],
      [504, "AI_PROVIDER_TIMEOUT"],
    ] as const) {
      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            requestId: "assistance-error-" + status,
            error: {
              code,
              message: "temporary failure",
              field: null,
              imageIndex: null,
              retryable: true,
            },
          }),
          { status }
        )
      )

      const error = await new GloriaAssistanceClient(options())
        .generate(request)
        .catch((value) => value)
      expect(error.httpStatus).toBe(status)
      expect(error.assistanceCode).toBe(code)
      expect(error.retryable).toBe(true)
    }
  })

  it("rejects a non-json error response without inventing an Assistance id", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response("proxy error", { status: 502 })
    )

    const error = await new GloriaAssistanceClient(options())
      .generate(request)
      .catch((value) => value)
    expect(error.category).toBe("invalid_error_response")
    expect(error.assistanceRequestId).toBeUndefined()
    expect(error.retryable).toBe(false)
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

  it("uses the 210 second consumer timeout", async () => {
    const timeout = jest
      .spyOn(AbortSignal, "timeout")
      .mockImplementation((_milliseconds: number) => {
        return new AbortController().signal
      })

    await new GloriaAssistanceClient(options()).generate(request)

    expect(timeout).toHaveBeenCalledWith(210_000)
  })

  it("classifies a transport timeout as an unknown non-retryable outcome", async () => {
    fetchMock.mockRejectedValueOnce(
      new DOMException("The operation timed out", "TimeoutError")
    )

    const error = await new GloriaAssistanceClient(options())
      .generate(request)
      .catch((value) => value)
    expect(error).toBeInstanceOf(GloriaAssistanceError)
    expect(error.category).toBe("timeout")
    expect(error.retryable).toBe(false)
    expect(error.assistanceRequestId).toBeUndefined()
  })

  it("classifies a connection failure without inventing an Assistance envelope", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"))

    const error = await new GloriaAssistanceClient(options())
      .generate(request)
      .catch((value) => value)
    expect(error.category).toBe("connection")
    expect(error.retryable).toBe(false)
    expect(error.assistanceRequestId).toBeUndefined()
  })

  it("rejects a matched financial concept that was not sent in the catalog", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ...responseBody,
          financialConcept: {
            financialConceptId: "not-sent",
            status: "MATCHED",
          },
        }),
        { status: 200 }
      )
    )

    await expect(
      new GloriaAssistanceClient(options()).generate(request)
    ).rejects.toMatchObject({
      category: "invalid_success_response",
      retryable: false,
    })
  })

  it("accepts the canonical decimal grammar in every numeric field", async () => {
    for (const value of ["160.31", "160", "1.895", "0.806", "0.00"]) {
      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ...responseBody,
            purchase: {
              ...responseBody.purchase,
              total: value,
              tax: value,
              items: [
                {
                  name: "Toner",
                  quantity: value,
                  price: value,
                  total: value,
                },
              ],
            },
          }),
          { status: 200 }
        )
      )

      await expect(
        new GloriaAssistanceClient(options()).generate(request)
      ).resolves.toBeTruthy()
    }
  })

  it("rejects decimal separators, leading zeroes and scientific notation", async () => {
    for (const value of ["160,31", "01.50", "1e3"]) {
      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ...responseBody,
            purchase: {
              ...responseBody.purchase,
              total: value,
            },
          }),
          { status: 200 }
        )
      )

      await expect(
        new GloriaAssistanceClient(options()).generate(request)
      ).rejects.toMatchObject({ category: "invalid_success_response" })
    }
  })

  it("accepts incomplete and review responses with no extracted products", async () => {
    for (const status of ["INCOMPLETE", "REVIEW_REQUIRED"] as const) {
      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ...responseBody,
            status,
            purchase: {
              ...responseBody.purchase,
              items: [],
            },
            financialConcept: {
              financialConceptId: null,
              status: "NOT_EVALUATED",
            },
          }),
          { status: 200 }
        )
      )

      await expect(
        new GloriaAssistanceClient(options()).generate(request)
      ).resolves.toBeTruthy()
    }
  })

  it("rejects fields outside the response contract", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ ...responseBody, unexpected: true }), {
        status: 200,
      })
    )

    await expect(
      new GloriaAssistanceClient(options()).generate(request)
    ).rejects.toMatchObject({ category: "invalid_success_response" })
  })
})
