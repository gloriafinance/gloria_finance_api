import { z } from "zod"
import {
  RedirectUriSyntaxSchema,
  isNativePrivateUseRedirectUri,
} from "@better-auth/core/utils/redirect-uri"

const httpsUrl = z.string().refine((value) => {
  if (!URL.canParse(value)) return false
  const url = new URL(value)
  return (
    url.href === value &&
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.hash &&
    !url.search
  )
})
// OAuth response parameters cannot be supplied by a registered callback.
const reservedCallbackFields = new Set([
  "code",
  "state",
  "iss",
  "error",
  "error_description",
  "error_uri",
  "access_token",
  "refresh_token",
  "id_token",
  "token_type",
  "expires_in",
  "scope",
  "response",
  "session_state",
])
export function isMcpRedirectUri(value: string): boolean {
  if (!RedirectUriSyntaxSchema.safeParse(value).success) return false
  const url = new URL(value)
  // Repeat the SDK's registration transport/private-use policy when reading
  // a persisted redirect. A corrupt legacy row must not become a callback.
  const safeTransport =
    url.protocol === "https:" ||
    (url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) ||
    isNativePrivateUseRedirectUri(url)
  return (
    safeTransport &&
    url.href === value &&
    !value.includes("#") &&
    !url.username &&
    !url.password &&
    ![...url.searchParams.keys()].some((key) => reservedCallbackFields.has(key))
  )
}
const scope = z
  .string()
  .min(1)
  .refine((value) => !/[^\x21\x23-\x5B\x5D-\x7E]/.test(value))
const uniqueStrings = (values: string[]) =>
  new Set(values).size === values.length

export const mcpOAuthConfigSchema = z.strictObject({
  mongoUri: z.string().min(1),
  issuer: httpsUrl.refine((value) => {
    if (!URL.canParse(value)) return false
    const url = new URL(value)
    return url.pathname !== "/" && !url.pathname.endsWith("/")
  }),
  resource: httpsUrl,
  loginPage: httpsUrl,
  consentPage: httpsUrl,
  secret: z.string().min(32),
  scopes: z
    .array(scope)
    .min(2)
    .refine(uniqueStrings)
    .refine(
      (scopes) =>
        scopes.includes("offline_access") && !scopes.includes("openid")
    ),
  operatorUserIds: z
    .array(
      z
        .string()
        .min(1)
        .refine((value) => value.trim() === value)
    )
    .min(1)
    .refine(uniqueStrings),
})

export type McpOAuthConfig = z.infer<typeof mcpOAuthConfigSchema>

export const mcpClientRegistrationSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("host"),
    name: z.string().min(1),
    redirectUris: z
      .array(z.url().refine(isMcpRedirectUri))
      .min(1)
      .refine(uniqueStrings),
    applicationType: z.enum(["web", "native"]),
    authMethod: z.enum(["none", "client_secret_post"]),
    scopes: z.array(scope).min(1).refine(uniqueStrings),
  }),
  z.strictObject({
    kind: z.literal("resource-verifier"),
    name: z.string().min(1),
    redirectUri: httpsUrl,
  }),
])

export type McpClientRegistration = z.infer<typeof mcpClientRegistrationSchema>
export type McpRegisteredClient =
  | { kind: "host"; clientId: string; authMethod: "none" }
  | {
      kind: "host" | "resource-verifier"
      clientId: string
      authMethod: "client_secret_post"
      clientSecret: string
    }

// Private operator command only. A new capability is added to the existing
// host registration without modifying redirects, credentials or grants.
export const mcpClientScopeUpdateSchema = z.strictObject({
  kind: z.literal("host-scope-update"),
  clientId: z
    .string()
    .min(1)
    .refine((value) => value.trim() === value),
  addScopes: z.array(scope).min(1).refine(uniqueStrings),
})
export type McpClientScopeUpdate = z.infer<typeof mcpClientScopeUpdateSchema>
export type McpUpdatedClientScopes = {
  kind: "host-scope-update"
  clientId: string
  scopes: string[]
}
