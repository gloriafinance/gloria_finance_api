import { AsyncLocalStorage } from "node:async_hooks"
import {
  getOAuthProviderApi,
  getOAuthProviderState,
  type OAuthOptions,
} from "@better-auth/oauth-provider"
import { createAuthMiddleware, isAPIError } from "better-auth/api"
import { MongoServerError } from "mongodb"
import { sameScopes } from "../../domain/McpAuthorizationAttempt"
import type { McpAuthorizationLifecycle } from "../../applications/mcp/McpAuthorizationLifecycle"
import type { McpGrantPrimitives } from "../../domain/McpGrant"
import { McpAuthorizationError } from "../../domain/exceptions/McpAuthorizationError"
import {
  authorizationRequest,
  attemptId,
  oauthError,
  parseScopes,
} from "./McpOAuthRequest"

export type McpTokenFlow = {
  clientId: string
  grant?: McpGrantPrimitives
  scopes?: string[]
  verified?: boolean
}

type RefreshRow = {
  userId: string
  clientId: string
  referenceId: string
  scopes: string[]
  resources: string[]
  expiresAt: Date
  revoked?: Date | null
}

function exactResource(
  resources: string[] | undefined,
  configured: string
): boolean {
  return (
    Array.isArray(resources) &&
    resources.length === 1 &&
    resources[0] === configured
  )
}

async function active(
  lifecycle: McpAuthorizationLifecycle,
  grantId: string,
  userId: string,
  clientId: string,
  scopes: string[],
  error: string
): Promise<McpGrantPrimitives> {
  try {
    return await lifecycle.requireActive(grantId, userId, clientId, scopes)
  } catch (failure) {
    if (failure instanceof McpAuthorizationError) throw oauthError(error)
    throw failure
  }
}

export function mcpGrantHooks(
  lifecycle: McpAuthorizationLifecycle,
  resource: string,
  consentPage: string,
  issuer: string,
  flow: AsyncLocalStorage<McpTokenFlow>
) {
  async function parameters() {
    const state = await getOAuthProviderState()
    if (!state?.query) throw oauthError("invalid_grant")
    const query = new URLSearchParams(state.query)
    return {
      attemptId: attemptId(query),
      request: authorizationRequest(query, resource),
    }
  }

  const options: Pick<
    OAuthOptions<string[]>,
    "postLogin" | "customAccessTokenClaims" | "customTokenResponseFields"
  > = {
    postLogin: {
      page: consentPage, // shouldRedirect never redirects; the initial request requires explicit consent.
      shouldRedirect: async ({ user, session }) => {
        const params = await parameters()
        try {
          await lifecycle.bind(
            params.attemptId,
            params.request,
            user.id,
            session.id
          )
        } catch (error) {
          if (error instanceof McpAuthorizationError)
            throw oauthError("invalid_grant")
          throw error
        }
        return false
      },
      consentReferenceId: async ({ user, session, scopes }) => {
        const params = await parameters()
        try {
          return await lifecycle.consentReference(
            params.attemptId,
            params.request,
            user.id,
            session.id,
            scopes
          )
        } catch (error) {
          if (error instanceof McpAuthorizationError)
            throw oauthError("invalid_grant")
          throw error
        }
      },
    },
    customAccessTokenClaims: async ({
      user,
      referenceId,
      scopes,
      resources,
    }) => {
      if (!user || !referenceId || !exactResource(resources, resource))
        throw oauthError("invalid_token")
      // The provider's custom claims hook is invoked at opaque introspection.
      // Client binding is also verified against the provider's client_id before
      // returning any authorizable token to the resource server.
      const grant = await lifecycle
        .requireActiveReference(referenceId, user.id, scopes)
        .catch((error) => {
          if (error instanceof McpAuthorizationError)
            throw oauthError("invalid_token")
          throw error
        })
      return {
        gloria_grant_id: grant.grantId,
        gloria_church_id: grant.churchId,
      }
    },
    customTokenResponseFields: async ({
      grantType,
      user,
      scopes,
      verificationValue,
    }) => {
      const current = flow.getStore()
      if (!current || !user) throw oauthError("invalid_grant")
      if (grantType === "authorization_code") {
        if (
          !verificationValue?.referenceId ||
          verificationValue.query.client_id !== current.clientId ||
          !exactResource(verificationValue.resource, resource)
        )
          throw oauthError("invalid_grant")
        current.grant = await active(
          lifecycle,
          verificationValue.referenceId,
          user.id,
          current.clientId,
          scopes,
          "invalid_grant"
        )
      } else if (
        grantType === "refresh_token" &&
        current.grant &&
        current.grant.userId === user.id
      ) {
        current.grant = await active(
          lifecycle,
          current.grant.grantId,
          user.id,
          current.clientId,
          scopes,
          "invalid_grant"
        )
      } else {
        throw oauthError("invalid_grant")
      }
      current.scopes = [...scopes]
      return {}
    },
  }

  return {
    options,
    plugin: (providerOptions: OAuthOptions<string[]>) => ({
      id: "gloria-oauth-grant-guard",
      schema: {
        mcpRefreshUse: {
          fields: {
            tokenHash: {
              type: "string" as const,
              required: true,
              unique: true,
            },
            grantId: { type: "string" as const, required: true },
            expiresAt: { type: "date" as const, required: true },
          },
        },
      },
      hooks: {
        before: [
          {
            matcher: (ctx: { path?: string; body?: { grant_type?: string } }) =>
              ctx.path === "/oauth2/token" &&
              ctx.body?.grant_type === "refresh_token",
            handler: createAuthMiddleware(async (ctx) => {
              const current = flow.getStore()
              if (!current) throw oauthError("invalid_grant")
              const api = getOAuthProviderApi(
                ctx,
                providerOptions,
                "refresh_token"
              )
              const client = await api.authenticateClient({
                requireCredentials: false,
              })
              if (
                client.clientId !== current.clientId ||
                typeof ctx.body?.refresh_token !== "string"
              )
                throw oauthError("invalid_grant")
              // No prefix or formatRefreshToken configured; use the official
              // hashToken API on the original opaque refresh value.
              const tokenHash = await api.hashToken(
                ctx.body.refresh_token,
                "refresh_token"
              )
              const row = await ctx.context.adapter.findOne<RefreshRow>({
                model: "oauthRefreshToken",
                where: [
                  {
                    field: "token",
                    value: tokenHash,
                  },
                ],
              })
              if (
                !row ||
                !row.referenceId ||
                row.clientId !== current.clientId ||
                !row.userId ||
                !exactResource(row.resources, resource) ||
                !(row.expiresAt instanceof Date) ||
                row.expiresAt.getTime() <= Date.now()
              ) {
                throw oauthError("invalid_grant")
              }
              const scopes =
                typeof ctx.body.scope === "string"
                  ? parseScopes(ctx.body.scope)
                  : row.scopes
              if (
                !Array.isArray(row.scopes) ||
                !scopes.every((scope) => row.scopes.includes(scope))
              )
                throw oauthError("invalid_scope")
              current.grant = await active(
                lifecycle,
                row.referenceId,
                row.userId,
                row.clientId,
                scopes,
                "invalid_grant"
              )
              if (row.revoked) {
                // The provider's replay cleanup is keyed by user/client, not
                // generation. Revoke exactly this grant instead, so it never
                // deletes credentials of a newer generation.
                await lifecycle.disconnect(row.userId, row.referenceId)
                throw oauthError("invalid_grant")
              }
              try {
                await ctx.context.adapter.create({
                  model: "mcpRefreshUse",
                  data: {
                    tokenHash,
                    grantId: row.referenceId,
                    expiresAt: row.expiresAt,
                  },
                })
              } catch (error) {
                if (
                  !(error instanceof MongoServerError) ||
                  error.code !== 11000
                )
                  throw error
                const latest = await ctx.context.adapter.findOne<RefreshRow>({
                  model: "oauthRefreshToken",
                  where: [{ field: "token", value: tokenHash }],
                })
                // A duplicate in flight is not confirmed replay yet. Never
                // pass it to the provider; revoke only the exact grant if the
                // original token is already confirmed rotated.
                if (latest?.referenceId === row.referenceId && latest.revoked) {
                  await lifecycle.disconnect(row.userId, row.referenceId)
                }
                throw oauthError("invalid_grant")
              }
            }),
          },
        ],
        after: [
          {
            matcher: (ctx: { path?: string }) => ctx.path === "/oauth2/token",
            handler: createAuthMiddleware(async (ctx) => {
              const response = ctx.context.returned
              if (isAPIError(response)) return
              const current = flow.getStore()
              if (
                !current?.grant ||
                !current.scopes ||
                typeof response !== "object" ||
                !response ||
                !("access_token" in response) ||
                typeof response.access_token !== "string"
              ) {
                throw oauthError("invalid_grant")
              }
              const api = getOAuthProviderApi(ctx, providerOptions)
              const grant = current.grant
              const claims = await api.validateAccessToken(
                response.access_token,
                grant.clientId
              )
              if (
                !claims.active ||
                claims.iss !== issuer ||
                claims.sub !== grant.userId ||
                claims.client_id !== grant.clientId ||
                !(
                  claims.aud === resource ||
                  (Array.isArray(claims.aud) &&
                    claims.aud.length === 1 &&
                    claims.aud[0] === resource)
                ) ||
                typeof claims.exp !== "number" ||
                claims.exp <= Math.floor(Date.now() / 1000) ||
                typeof claims.scope !== "string" ||
                !sameScopes(parseScopes(claims.scope), current.scopes) ||
                claims.gloria_grant_id !== grant.grantId ||
                claims.gloria_church_id !== grant.churchId ||
                claims.token_type !== "Bearer" ||
                claims.cnf !== undefined
              )
                throw oauthError("invalid_grant")
              if (
                "refresh_token" in response &&
                response.refresh_token !== undefined
              ) {
                if (typeof response.refresh_token !== "string")
                  throw oauthError("invalid_grant")
                const fresh = await ctx.context.adapter.findOne<RefreshRow>({
                  model: "oauthRefreshToken",
                  where: [
                    {
                      field: "token",
                      value: await api.hashToken(
                        response.refresh_token,
                        "refresh_token"
                      ),
                    },
                  ],
                })
                if (
                  !fresh ||
                  fresh.referenceId !== grant.grantId ||
                  fresh.userId !== grant.userId ||
                  fresh.clientId !== grant.clientId ||
                  !exactResource(fresh.resources, resource) ||
                  !sameScopes(fresh.scopes, current.scopes) ||
                  fresh.revoked ||
                  !(fresh.expiresAt instanceof Date) ||
                  fresh.expiresAt.getTime() <= Date.now()
                ) {
                  throw oauthError("invalid_grant")
                }
              }
              current.verified = true
            }),
          },
        ],
      },
    }),
  }
}
