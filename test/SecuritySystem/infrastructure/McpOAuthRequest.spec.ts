import { describe, expect, it } from "bun:test"
import { APIError } from "better-auth/api"
import {
  initialAuthorization,
  readTokenRequest,
} from "@/SecuritySystem/infrastructure/oauth/McpOAuthRequest"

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

  it("accepts Muse login_hint with prompt=login without binding an identity", () => {
    const expected = initialAuthorization(openAiParameters(), resource)
    const params = openAiParameters({
      prompt: "login",
      login_hint: "other-synthetic-user@example.test",
    })
    expect(initialAuthorization(params, resource)).toEqual(expected)
  })

  it("rejects empty or duplicate login_hint values", () => {
    for (const hints of [[""], ["one@example.test", "two@example.test"]]) {
      const params = openAiParameters({ prompt: "login" })
      for (const hint of hints) params.append("login_hint", hint)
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
    }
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

describe("MCP OAuth token resource compatibility", () => {
  for (const grantType of ["authorization_code", "refresh_token"] as const) {
    const tokenRequest = (resources: string[]) => {
      const params = new URLSearchParams({
        grant_type: grantType,
        client_id: "synthetic-client",
      })
      if (grantType === "authorization_code") {
        params.set("code", "synthetic-code")
        params.set("redirect_uri", "https://host.example.test/callback")
        params.set("code_verifier", "a".repeat(43))
      } else {
        params.set("refresh_token", "synthetic-token")
      }
      for (const value of resources) params.append("resource", value)
      return new Request("https://gloria.example.test/oauth/oauth2/token", {
        method: "POST",
        body: params,
      })
    }
    it(`provides the exact configured resource for ${grantType} only when omitted`, async () => {
      const parsed = await readTokenRequest(tokenRequest([]), resource)
      expect(
        new URLSearchParams(await parsed.request.text()).getAll("resource")
      ).toEqual([resource])
      const explicit = tokenRequest([resource])
      expect((await readTokenRequest(explicit, resource)).request).toBe(
        explicit
      )
      for (const values of [
        [""],
        ["https://wrong.example.test/mcp"],
        [resource, resource],
      ]) {
        await expect(
          readTokenRequest(tokenRequest(values), resource)
        ).rejects.toMatchObject({ statusCode: 400 })
      }
    })
  }
})
