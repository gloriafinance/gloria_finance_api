import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test"
import { GCPAuthService } from "@/package/gcp/infrastructure/GCPAuth.service"
import {
  GloriaAssistanceClient,
  GloriaAssistanceError,
  validateGloriaAssistanceResponse,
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

const expenseRequest: GloriaAssistanceRequest = {
  ...request,
  operationType: "EXPENSE",
  description: "Abastecimento de combustível",
  financialConcepts: [
    { financialConceptId: "concept-expense-1", name: "Combustível" },
  ],
}

const expenseResponse = (
  overrides: Record<string, unknown> = {}
): Record<string, unknown> => ({
  requestId: "expense-request-1",
  operationType: "EXPENSE",
  status: "VALID",
  expense: {
    date: "2026-09-17",
    currency: "BRL",
    amount: "20.00",
  },
  financialConcept: {
    financialConceptId: "concept-expense-1",
    status: "MATCHED",
  },
  issues: [],
  ...overrides,
})

const incomeCashRequest: GloriaAssistanceRequest = {
  ...request,
  operationType: "INCOME",
  description: "Oferta do culto de domingo",
  financialConcepts: [
    { financialConceptId: "income-concept-1", name: "Ofertas de culto" },
  ],
  images: [],
}

const incomeBankRequest: GloriaAssistanceRequest = {
  ...incomeCashRequest,
  description: "Diezmo de un visitante",
  financialConcepts: [
    { financialConceptId: "income-concept-2", name: "Diezmos" },
  ],
  images: ["BANK-RECEIPT-BASE64"],
}

const incomeCashResponse = (
  overrides: Record<string, unknown> = {}
): Record<string, unknown> => ({
  requestId: "income-cash-response-1",
  operationType: "INCOME",
  status: "VALID",
  financialConcept: {
    financialConceptId: "income-concept-1",
    status: "MATCHED",
  },
  issues: [],
  ...overrides,
})

const incomeBankResponse = (
  overrides: Record<string, unknown> = {}
): Record<string, unknown> => ({
  requestId: "income-bank-response-1",
  operationType: "INCOME",
  status: "VALID",
  income: { date: "2026-12-22", amount: "150.00" },
  financialConcept: {
    financialConceptId: "income-concept-2",
    status: "MATCHED",
  },
  issues: [],
  ...overrides,
})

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

  it("sends the EXPENSE contract without changing decimal strings", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(expenseResponse()), { status: 200 })
    )

    await expect(
      new GloriaAssistanceClient(options()).generate(expenseRequest)
    ).resolves.toMatchObject({
      operationType: "EXPENSE",
      expense: { date: "2026-09-17", currency: "BRL", amount: "20.00" },
    })

    const [, init] = fetchMock.mock.calls[0]!
    expect(JSON.parse(String(init!.body))).toEqual({
      operationType: "EXPENSE",
      provider: "deepseek",
      model: "deepseek-flash",
      reasoningEffort: "high",
      lang: "pt-BR",
      country: "BR",
      description: expenseRequest.description,
      financialConcepts: expenseRequest.financialConcepts,
      images: ["BASE64"],
    })
  })

  it("sends CASH INCOME without amount, date, currency or images", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(incomeCashResponse()), { status: 200 })
    )

    const result = await new GloriaAssistanceClient(options()).generate(
      incomeCashRequest
    )

    expect(result).toMatchObject({
      requestId: "income-cash-response-1",
      operationType: "INCOME",
      status: "VALID",
    })
    expect(result).not.toHaveProperty("income")
    const [, init] = fetchMock.mock.calls[0]!
    expect(JSON.parse(String(init!.body))).toEqual({
      operationType: "INCOME",
      provider: "deepseek",
      model: "deepseek-flash",
      reasoningEffort: "high",
      lang: "pt-BR",
      country: "BR",
      description: incomeCashRequest.description,
      financialConcepts: incomeCashRequest.financialConcepts,
      images: [],
    })
  })

  it("sends bank INCOME with exactly one image and only date/amount in income", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(incomeBankResponse()), { status: 200 })
    )

    await expect(
      new GloriaAssistanceClient(options()).generate(incomeBankRequest)
    ).resolves.toMatchObject({
      operationType: "INCOME",
      income: { date: "2026-12-22", amount: "150.00" },
    })

    const [, init] = fetchMock.mock.calls[0]!
    expect(JSON.parse(String(init!.body))).toEqual({
      operationType: "INCOME",
      provider: "deepseek",
      model: "deepseek-flash",
      reasoningEffort: "high",
      lang: "pt-BR",
      country: "BR",
      description: incomeBankRequest.description,
      financialConcepts: incomeBankRequest.financialConcepts,
      images: ["BANK-RECEIPT-BASE64"],
    })
  })

  it("requires an explicit INCOME modality when validating a response", () => {
    expect(() =>
      Reflect.apply(validateGloriaAssistanceResponse, undefined, [
        incomeCashResponse(),
        "INCOME",
        undefined,
      ])
    ).toThrow("income modality is required")
  })

  it("accepts INCOME MATCHED, UNDEFINED and ERROR classifications", async () => {
    for (const status of ["MATCHED", "UNDEFINED", "ERROR"] as const) {
      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify(
            incomeBankResponse({
              financialConcept:
                status === "MATCHED"
                  ? { financialConceptId: "income-concept-2", status }
                  : { financialConceptId: null, status },
            })
          ),
          { status: 200 }
        )
      )

      await expect(
        new GloriaAssistanceClient(options()).generate(incomeBankRequest)
      ).resolves.toMatchObject({ status: "VALID", operationType: "INCOME" })
    }
  })

  it("accepts the documented non-VALID bank INCOME states", async () => {
    const cases = [
      {
        status: "INVALID",
        income: null,
        field: "",
      },
      {
        status: "INCOMPLETE",
        income: { date: null, amount: "150.00" },
        field: "/income/date",
      },
      {
        status: "INCOMPLETE",
        income: null,
        field: "",
      },
      {
        status: "REVIEW_REQUIRED",
        income: { date: "2026-12-22", amount: "150.00" },
        field: "/income/amount",
      },
    ] as const

    for (const testCase of cases) {
      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify(
            incomeBankResponse({
              status: testCase.status,
              income: testCase.income,
              financialConcept: {
                financialConceptId: null,
                status: "NOT_EVALUATED",
              },
              issues: [
                {
                  code: "DOCUMENT_ISSUE",
                  field: testCase.field,
                  message: "Document issue",
                },
              ],
            })
          ),
          { status: 200 }
        )
      )

      await expect(
        new GloriaAssistanceClient(options()).generate(incomeBankRequest)
      ).resolves.toMatchObject({
        status: testCase.status,
        operationType: "INCOME",
      })
    }
  })

  it("rejects incoherent non-VALID bank INCOME states", async () => {
    const cases = [
      {
        status: "REVIEW_REQUIRED",
        income: { date: null, amount: "150.00" },
      },
      {
        status: "REVIEW_REQUIRED",
        income: { date: "2026-12-22", amount: null },
      },
      {
        status: "REVIEW_REQUIRED",
        income: { date: "2026-12-22", amount: "0" },
      },
      {
        status: "INCOMPLETE",
        income: { date: "2026-12-22", amount: "150.00" },
      },
    ] as const

    for (const testCase of cases) {
      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify(
            incomeBankResponse({
              status: testCase.status,
              income: testCase.income,
              financialConcept: {
                financialConceptId: null,
                status: "NOT_EVALUATED",
              },
              issues: [
                {
                  code: "DOCUMENT_ISSUE",
                  field: "/income/amount",
                  message: "Document issue",
                },
              ],
            })
          ),
          { status: 200 }
        )
      )

      await expect(
        new GloriaAssistanceClient(options()).generate(incomeBankRequest)
      ).rejects.toMatchObject({ category: "invalid_success_response" })
    }
  })

  it("rejects an INCOME modality mismatch, invalid document state or currency", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify(
          incomeBankResponse({
            operationType: "EXPENSE",
          })
        ),
        { status: 200 }
      )
    )
    await expect(
      new GloriaAssistanceClient(options()).generate(incomeBankRequest)
    ).rejects.toMatchObject({ category: "invalid_success_response" })

    const cashWithIncome = incomeCashResponse({ income: null })
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(cashWithIncome), { status: 200 })
    )
    await expect(
      new GloriaAssistanceClient(options()).generate(incomeCashRequest)
    ).rejects.toMatchObject({ category: "invalid_success_response" })

    const { income: _income, ...bankWithoutIncome } = incomeBankResponse()
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(bankWithoutIncome), { status: 200 })
    )
    await expect(
      new GloriaAssistanceClient(options()).generate(incomeBankRequest)
    ).rejects.toMatchObject({ category: "invalid_success_response" })

    for (const body of [
      incomeBankResponse({ income: null }),
      incomeBankResponse({
        status: "INCOMPLETE",
        financialConcept: {
          financialConceptId: null,
          status: "NOT_EVALUATED",
        },
        issues: [],
      }),
      incomeBankResponse({
        status: "INVALID",
        financialConcept: {
          financialConceptId: null,
          status: "NOT_EVALUATED",
        },
        income: { date: "2026-12-22", amount: "150.00" },
        issues: [
          { code: "DOCUMENT_ISSUE", field: "", message: "Document issue" },
        ],
      }),
      incomeBankResponse({
        income: { date: "2026-12-22", amount: "150.00", currency: "BRL" },
      }),
    ]) {
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify(body), { status: 200 })
      )
      await expect(
        new GloriaAssistanceClient(options()).generate(incomeBankRequest)
      ).rejects.toMatchObject({ category: "invalid_success_response" })
    }
  })

  it("rejects an INCOME concept that was not sent in the catalog", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify(
          incomeBankResponse({
            financialConcept: {
              financialConceptId: "income-concept-not-sent",
              status: "MATCHED",
            },
          })
        ),
        { status: 200 }
      )
    )

    await expect(
      new GloriaAssistanceClient(options()).generate(incomeBankRequest)
    ).rejects.toMatchObject({ category: "invalid_success_response" })
  })

  it("rejects an INCOME request with more than one image before authentication", async () => {
    const invalidRequest = { ...incomeBankRequest, images: ["A", "B"] }

    await expect(
      new GloriaAssistanceClient(options()).generate(invalidRequest)
    ).rejects.toThrow("zero or one image")
    expect(getInstance).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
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

  it("accepts EXPENSE VALID classification states", async () => {
    for (const status of ["MATCHED", "UNDEFINED", "ERROR"] as const) {
      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify(
            expenseResponse({
              financialConcept:
                status === "MATCHED"
                  ? {
                      financialConceptId: "concept-expense-1",
                      status,
                    }
                  : { financialConceptId: null, status },
            })
          ),
          { status: 200 }
        )
      )

      await expect(
        new GloriaAssistanceClient(options()).generate(expenseRequest)
      ).resolves.toMatchObject({ status: "VALID", operationType: "EXPENSE" })
    }
  })

  it("accepts EXPENSE non-valid states with preserved null fields", async () => {
    for (const status of [
      "INVALID",
      "INCOMPLETE",
      "REVIEW_REQUIRED",
    ] as const) {
      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify(
            expenseResponse({
              status,
              expense:
                status === "INVALID"
                  ? null
                  : { date: "2026-09-17", currency: null, amount: null },
              financialConcept: {
                financialConceptId: null,
                status: "NOT_EVALUATED",
              },
              issues: [
                {
                  code: "MISSING_FIELD",
                  field: "/expense/currency",
                  message: "Currency is missing",
                },
              ],
            })
          ),
          { status: 200 }
        )
      )

      await expect(
        new GloriaAssistanceClient(options()).generate(expenseRequest)
      ).resolves.toMatchObject({ status, operationType: "EXPENSE" })
    }
  })

  it("rejects EXPENSE responses with invalid dates, non-positive amounts or foreign keys", async () => {
    for (const expense of [
      { date: "2026-02-30", currency: "BRL", amount: "20.00" },
      { date: "2026-09-17", currency: "BRL", amount: "0.00" },
      { date: "2026-09-17", currency: "BRL", amount: "-1.00" },
    ]) {
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify(expenseResponse({ expense })), {
          status: 200,
        })
      )
      await expect(
        new GloriaAssistanceClient(options()).generate(expenseRequest)
      ).rejects.toMatchObject({ category: "invalid_success_response" })
    }

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify(
          expenseResponse({
            financialConcept: {
              financialConceptId: "not-sent",
              status: "MATCHED",
            },
          })
        ),
        { status: 200 }
      )
    )
    await expect(
      new GloriaAssistanceClient(options()).generate(expenseRequest)
    ).rejects.toMatchObject({ category: "invalid_success_response" })
  })

  it("enforces the 64-character EXPENSE amount limit without numeric conversion", async () => {
    const amount64 = `1${"0".repeat(61)}.0`
    expect(amount64).toHaveLength(64)

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify(
          expenseResponse({
            expense: {
              date: "2026-09-17",
              currency: "BRL",
              amount: amount64,
            },
          })
        ),
        { status: 200 }
      )
    )
    await expect(
      new GloriaAssistanceClient(options()).generate(expenseRequest)
    ).resolves.toMatchObject({ status: "VALID", operationType: "EXPENSE" })

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify(
          expenseResponse({
            expense: {
              date: "2026-09-17",
              currency: "BRL",
              amount: `${amount64}0`,
            },
          })
        ),
        { status: 200 }
      )
    )
    await expect(
      new GloriaAssistanceClient(options()).generate(expenseRequest)
    ).rejects.toMatchObject({ category: "invalid_success_response" })

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify(
          expenseResponse({
            status: "INCOMPLETE",
            expense: { date: "2026-09-17", currency: null, amount: null },
            financialConcept: {
              financialConceptId: null,
              status: "NOT_EVALUATED",
            },
            issues: [
              {
                code: "MISSING_FIELD",
                field: "/expense/amount",
                message: "Amount is missing",
              },
            ],
          })
        ),
        { status: 200 }
      )
    )
    await expect(
      new GloriaAssistanceClient(options()).generate(expenseRequest)
    ).resolves.toMatchObject({ status: "INCOMPLETE" })
  })

  it("rejects operation-mismatched and cross-operation response fields", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify(expenseResponse({ operationType: "PURCHASE" })),
        { status: 200 }
      )
    )
    await expect(
      new GloriaAssistanceClient(options()).generate(expenseRequest)
    ).rejects.toMatchObject({ category: "invalid_success_response" })

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(expenseResponse({ purchase: null })), {
        status: 200,
      })
    )
    await expect(
      new GloriaAssistanceClient(options()).generate(expenseRequest)
    ).rejects.toMatchObject({ category: "invalid_success_response" })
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
