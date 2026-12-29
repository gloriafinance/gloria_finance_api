import { describe, expect, it } from "bun:test"
import { APIError } from "better-auth/api"
import { initialAuthorization } from "@/SecuritySystem/infrastructure/oauth/McpOAuthRequest"

const resource = "https://gloria.example.test/mcp"

function openAiParameters(overrides: Record<string, string> = {}) {
  return new URLSearchParams({
    response_type: "code",
    client_id: "openai-directory-client",
    redirect_uri: "https://chatgpt.com/connector/oauth/callback",
    resource,
    scope: "context:read offline_access",
    state: "synthetic-state",
    code_challenge: "a".repeat(43),
    code_challenge_method: "S256",
    ui_locales: "en-US",
    ...overrides,
  })
}

describe("MCP OAuth authorization request compatibility", () => {
  it("accepts OpenAI's optional ui_locales hint without weakening the resource contract", () => {
    expect(initialAuthorization(openAiParameters(), resource)).toMatchObject({
      clientId: "openai-directory-client",
      redirectUri: "https://chatgpt.com/connector/oauth/callback",
      resource,
      scopes: ["context:read", "offline_access"],
      state: "synthetic-state",
    })
  })

  it("rejects duplicate ui_locales values", () => {
    const params = openAiParameters()
    params.append("ui_locales", "pt-BR")
    let failure: unknown
    try {
      initialAuthorization(params, resource)
    } catch (error) {
      failure = error
    }
    expect(failure).toBeInstanceOf(APIError)
    expect(failure).toMatchObject({
      statusCode: 400,
      body: { error: "invalid_request" },
    })
  })

  it("still rejects an authorization request without the configured resource", () => {
    const params = openAiParameters()
    params.delete("resource")
    let failure: unknown
    try {
      initialAuthorization(params, resource)
    } catch (error) {
      failure = error
    }
    expect(failure).toBeInstanceOf(APIError)
    expect(failure).toMatchObject({
      statusCode: 400,
      body: { error: "invalid_request" },
    })
  })

  it("continues rejecting non-standard authorization parameters", () => {
    const params = openAiParameters({ unexpected: "value" })
    let failure: unknown
    try {
      initialAuthorization(params, resource)
    } catch (error) {
      failure = error
    }
    expect(failure).toBeInstanceOf(APIError)
    expect(failure).toMatchObject({
      statusCode: 400,
      body: { error: "invalid_request" },
    })
  })
})
