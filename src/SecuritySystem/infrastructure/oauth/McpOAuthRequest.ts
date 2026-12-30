import { z } from "zod"
import { APIError } from "better-auth/api"
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider"
import type { McpAuthorizationRequest } from "../../domain/McpAuthorizationAttempt"

export const ATTEMPT_PARAMETER = "gloria_attempt"
const initialFields = new Set([
  "response_type",
  "client_id",
  "redirect_uri",
  "resource",
  "scope",
  "state",
  "code_challenge",
  "code_challenge_method",
  "prompt",
  "ui_locales",
  "login_hint",
])

export function oauthError(
  error: string,
  status: "BAD_REQUEST" | "UNAUTHORIZED" | "FORBIDDEN" = "BAD_REQUEST"
): APIError {
  return new APIError(status, { error })
}

function required(params: URLSearchParams, key: string): string {
  const values = params.getAll(key)
  if (values.length !== 1 || !values[0]) throw oauthError("invalid_request")
  return values[0]
}

export function parseScopes(value: string): string[] {
  const scopes = value.split(" ")
  if (
    !scopes.length ||
    new Set(scopes).size !== scopes.length ||
    scopes.some((scope) => !scope || /[^\x21\x23-\x5B\x5D-\x7E]/.test(scope))
  ) {
    throw oauthError("invalid_scope")
  }
  return scopes
}

export function authorizationRequest(
  params: URLSearchParams,
  resource: string
): McpAuthorizationRequest {
  if (
    required(params, "response_type") !== "code" ||
    required(params, "code_challenge_method") !== "S256"
  )
    throw oauthError("invalid_request")
  const codeChallenge = required(params, "code_challenge")
  if (!/^[A-Za-z0-9_-]{43}$/.test(codeChallenge))
    throw oauthError("invalid_request")
  if (required(params, "resource") !== resource)
    throw oauthError("invalid_target")
  const states = params.getAll("state")
  if (states.length > 1 || (states.length === 1 && !states[0]))
    throw oauthError("invalid_request")
  return {
    clientId: required(params, "client_id"),
    redirectUri: required(params, "redirect_uri"),
    resource,
    scopes: parseScopes(required(params, "scope")),
    state: states[0] ?? null,
    codeChallenge,
  }
}

export function initialAuthorization(
  params: URLSearchParams,
  resource: string
): McpAuthorizationRequest {
  if ([...params.keys()].some((key) => !initialFields.has(key)))
    throw oauthError("invalid_request")
  const prompts = params.getAll("prompt")
  if (
    prompts.length > 1 ||
    (prompts.length &&
      !["login", "consent", "login consent", "consent login"].includes(
        prompts[0]!
      ))
  ) {
    throw oauthError("invalid_request")
  }
  const locales = params.getAll("ui_locales")
  if (locales.length > 1 || (locales.length === 1 && !locales[0]))
    throw oauthError("invalid_request")
  const loginHints = params.getAll("login_hint")
  if (loginHints.length > 1 || (loginHints.length === 1 && !loginHints[0]))
    throw oauthError("invalid_request")
  return authorizationRequest(params, resource)
}

export function attemptId(params: URLSearchParams): string {
  return required(params, ATTEMPT_PARAMETER)
}

// SDK 1.7.32 signs the exact interaction parameters, including repeated
// ba_param entries enumerating the signed keys. This is not the initial
// client authorization query and no other query parameters are accepted.
const interactionFields = new Set([
  ...initialFields,
  ATTEMPT_PARAMETER,
  "exp",
  "sig",
  "ba_iat",
  "ba_pl",
  "ba_param",
])

export async function signedAuthorization(
  query: string,
  secret: string,
  resource: string
): Promise<{
  id: string
  request: McpAuthorizationRequest
  sessionMarker: string | null
}> {
  const params = new URLSearchParams(query)
  if (
    !query ||
    query.trim() !== query ||
    query.startsWith("?") ||
    [...params.keys()].some(
      (key) =>
        !interactionFields.has(key) ||
        (key !== "ba_param" && params.getAll(key).length !== 1) ||
        !params.get(key)
    ) ||
    !/^\d+$/.test(required(params, "exp")) ||
    !/^\d+$/.test(required(params, "ba_iat"))
  )
    throw oauthError("invalid_grant")
  const names = params.getAll("ba_param")
  const signedKeys = new Set([...params.keys()].filter((key) => key !== "sig"))
  if (
    names.length !== signedKeys.size ||
    new Set(names).size !== names.length ||
    names.some((name) => !signedKeys.has(name)) ||
    !(await verifyOAuthQueryParams(query, secret))
  )
    throw oauthError("invalid_grant")
  return {
    id: attemptId(params),
    request: authorizationRequest(params, resource),
    sessionMarker: params.get("ba_pl"),
  }
}

export const operatorLoginBody = z.strictObject({
  email: z.email(),
  password: z.string().min(1),
})
export const loginBody = operatorLoginBody.extend({
  oauth_query: z.string().min(1),
})
export const consentBody = z.strictObject({
  accept: z.boolean(),
  scope: z.string().min(1),
  oauth_query: z.string().min(1),
})

export async function readJson<T>(
  request: Request,
  schema: z.ZodType<T>
): Promise<T> {
  if (
    !request.headers
      .get("content-type")
      ?.toLowerCase()
      .startsWith("application/json")
  )
    throw oauthError("invalid_request")
  const parsed = schema.safeParse(
    await request
      .clone()
      .json()
      .catch(() => null)
  )
  if (!parsed.success) throw oauthError("invalid_request")
  return parsed.data
}

export async function readTokenRequest(
  request: Request,
  resource: string
): Promise<{
  clientId: string
  grantType: "authorization_code" | "refresh_token"
  request: Request
}> {
  if (
    !request.headers
      .get("content-type")
      ?.toLowerCase()
      .startsWith("application/x-www-form-urlencoded") ||
    request.headers.has("authorization")
  )
    throw oauthError("invalid_request")
  const params = new URLSearchParams(await request.clone().text())
  const fields = new Set([
    "grant_type",
    "client_id",
    "client_secret",
    "resource",
    "code",
    "redirect_uri",
    "code_verifier",
    "refresh_token",
    "scope",
  ])
  if (
    [...params.keys()].some(
      (key) => !fields.has(key) || params.getAll(key).length !== 1
    )
  )
    throw oauthError("invalid_request")
  const grantType = required(params, "grant_type")
  if (grantType !== "authorization_code" && grantType !== "refresh_token")
    throw oauthError("unsupported_grant_type")
  // Use the same predefined resource as the initial authorization request.
  // Do not replace any explicit value, even an empty one.
  const omittedResource = !params.has("resource")
  if (omittedResource) params.set("resource", resource)
  if (required(params, "resource") !== resource)
    throw oauthError("invalid_target")
  if (grantType === "authorization_code") {
    required(params, "code")
    required(params, "redirect_uri")
    required(params, "code_verifier")
    if (params.has("refresh_token") || params.has("scope"))
      throw oauthError("invalid_request")
  } else {
    required(params, "refresh_token")
    if (
      params.has("code") ||
      params.has("redirect_uri") ||
      params.has("code_verifier")
    )
      throw oauthError("invalid_request")
    if (params.has("scope")) parseScopes(required(params, "scope"))
  }
  const clientId = required(params, "client_id")
  if (omittedResource) {
    const headers = new Headers(request.headers)
    headers.delete("content-length")
    request = new Request(request, { headers, body: params })
  }
  return { clientId, grantType, request }
}
