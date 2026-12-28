import { z } from "zod"
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider"
import {
  sameScopes,
  type McpAuthorizationRequest,
} from "../../domain/McpAuthorizationAttempt"
import { authorizationRequest, attemptId, oauthError } from "./McpOAuthRequest"
import { isMcpRedirectUri } from "./McpOAuthConfig"

const sdkRedirectBody = z.strictObject({
  redirect: z.literal(true),
  url: z.url(),
})

// These are the two redirect representations emitted by Better Auth 1.7.32.
// Do not forward other successful response shapes or arbitrary headers/bodies.
async function sdkRedirect(response: Response): Promise<URL> {
  const location = response.headers.get("location")
  if (
    response.status === 302 &&
    location &&
    URL.canParse(location) &&
    !location.includes("#") &&
    (await response.clone().text()) === ""
  ) {
    return new URL(location)
  }
  if (
    response.status === 200 &&
    location === null &&
    response.headers.get("content-type")?.includes("application/json")
  ) {
    const parsed = sdkRedirectBody.safeParse(
      await response
        .clone()
        .json()
        .catch(() => null)
    )
    if (parsed.success && !parsed.data.url.includes("#"))
      return new URL(parsed.data.url)
  }
  throw oauthError("invalid_grant")
}

function safeRedirect(response: Response, target: URL): Response {
  const headers = new Headers({ "Cache-Control": "no-store" })
  for (const cookie of response.headers.getSetCookie())
    headers.append("Set-Cookie", cookie)
  if (response.status === 302) {
    headers.set("Location", target.href)
    return new Response(null, { status: 302, headers })
  }
  return Response.json({ redirect: true, url: target.href }, { headers })
}

export async function interactionRedirect(
  response: Response,
  config: { loginPage: string; consentPage: string; secret: string },
  id: string,
  expected: McpAuthorizationRequest
): Promise<Response> {
  // SDK credential/policy failures are allowed only as sanitized HTTP errors.
  if (response.status >= 400 && response.status < 500) {
    return Response.json(
      { error: "invalid_request" },
      { status: response.status, headers: { "Cache-Control": "no-store" } }
    )
  }
  if (response.status >= 500)
    throw new Error("MCP OAuth interaction unavailable")
  const target = await sdkRedirect(response)
  const page = new URL(target)
  page.search = ""
  if (
    ![config.loginPage, config.consentPage].includes(page.href) ||
    !(await verifyOAuthQueryParams(target.search.slice(1), config.secret))
  ) {
    throw oauthError("invalid_grant")
  }
  const params = target.searchParams
  // SDK 1.7.32 signs these metadata fields alongside our initial parameters.
  // No response code, token, error, or unknown parameter is an interaction.
  const fields = new Set([
    "response_type",
    "client_id",
    "redirect_uri",
    "resource",
    "scope",
    "state",
    "code_challenge",
    "code_challenge_method",
    "prompt",
    "gloria_attempt",
    "exp",
    "sig",
    "ba_iat",
    "ba_pl",
    "ba_param",
  ])
  if ([...params.keys()].some((key) => !fields.has(key)))
    throw oauthError("invalid_grant")
  const actual = authorizationRequest(params, expected.resource)
  if (
    attemptId(params) !== id ||
    actual.clientId !== expected.clientId ||
    actual.redirectUri !== expected.redirectUri ||
    actual.codeChallenge !== expected.codeChallenge ||
    actual.state !== expected.state ||
    !sameScopes(actual.scopes, expected.scopes)
  ) {
    throw oauthError("invalid_grant")
  }
  return safeRedirect(response, target)
}

export async function callbackRedirect(
  response: Response,
  request: McpAuthorizationRequest,
  issuer: string,
  accepted: boolean
): Promise<Response> {
  if (!isMcpRedirectUri(request.redirectUri)) throw oauthError("invalid_grant")
  const target = await sdkRedirect(response)
  const registered = new URL(request.redirectUri)
  const params = target.searchParams
  const single = (name: string, value: string | null) =>
    params.getAll(name).length === (value === null ? 0 : 1) &&
    params.get(name) === value
  if (
    !single("state", request.state) ||
    !single("iss", issuer) ||
    (accepted
      ? !params.get("code") || params.getAll("code").length !== 1
      : !single("error", "access_denied") ||
        !single("error_description", "User denied access"))
  ) {
    throw oauthError("invalid_grant")
  }
  const remainder = new URL(target)
  for (const key of accepted
    ? ["code", "state", "iss"]
    : ["error", "error_description", "state", "iss"]) {
    remainder.searchParams.delete(key)
  }
  // Compare full canonical URL, including scheme/authority and exact ordered
  // multiset of callback query pairs (including duplicate registered values).
  const registeredQuery = registered.searchParams.toString()
  if (remainder.searchParams.toString() !== registeredQuery)
    throw oauthError("invalid_grant")
  remainder.search = ""
  registered.search = ""
  if (remainder.href !== registered.href) throw oauthError("invalid_grant")
  return safeRedirect(response, target)
}
