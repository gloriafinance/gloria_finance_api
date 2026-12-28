import { createHash } from "node:crypto"
import { APIError, createAuthEndpoint } from "better-auth/api"
import { setSessionCookie } from "better-auth/cookies"
import { z } from "zod"
import { MongoServerError } from "mongodb"
import type { AuthenticateMcpUser } from "../../applications/mcp/AuthenticateMcpUser"
import { InvalidPassword, UserDisabled, UserNotFound } from "../../domain"
import { McpAuthorizationError } from "../../domain/exceptions/McpAuthorizationError"

export function gloriaLoginPlugin(authentication: AuthenticateMcpUser) {
  return {
    id: "gloria-login",
    endpoints: {
      // Internal API only: McpOAuthProvider.handle never routes here.
      // SDK getSession(disableRefresh) still deletes expired DB sessions.
      // Reuse the SDK's signed cookie and read-only adapter lookup instead;
      // never refresh, delete, set cookies or expose the session token.
      gloriaPreviewSession: createAuthEndpoint(
        "/gloria/session-preview",
        { method: "GET", requireHeaders: true },
        async (ctx) => {
          const token = await ctx.getSignedCookie(
            ctx.context.authCookies.sessionToken.name,
            ctx.context.secret
          )
          if (typeof token !== "string" || !token)
            throw new APIError("UNAUTHORIZED", { error: "invalid_grant" })
          const current = await ctx.context.internalAdapter.findSession(token)
          if (
            !current ||
            current.session.token !== token ||
            current.session.userId !== current.user.id ||
            !current.session.id ||
            !current.user.id ||
            !(current.session.expiresAt instanceof Date) ||
            !Number.isFinite(current.session.expiresAt.getTime()) ||
            current.session.expiresAt.getTime() <= Date.now()
          )
            throw new APIError("UNAUTHORIZED", { error: "invalid_grant" })
          return ctx.json({
            userId: current.user.id,
            sessionId: current.session.id,
          })
        }
      ),
      gloriaLogin: createAuthEndpoint(
        "/gloria/login",
        {
          method: "POST",
          body: z.strictObject({
            email: z.email(),
            password: z.string().min(1),
            // Internal operator login has no OAuth flow; the HTTP adapter
            // requires the provider-signed query before exposing this route.
            oauth_query: z.string().min(1).optional(),
          }),
        },
        async (ctx) => {
          let userId: string
          try {
            const identity = await authentication.execute(ctx.body)
            userId = identity.userId
          } catch (error) {
            if (
              error instanceof InvalidPassword ||
              error instanceof UserDisabled ||
              error instanceof UserNotFound ||
              (error instanceof McpAuthorizationError &&
                error.name === "MCP_IDENTITY_NOT_ALLOWED")
            ) {
              throw new APIError("UNAUTHORIZED", {
                message: "Invalid Gloria credentials",
              })
            }
            throw new APIError("SERVICE_UNAVAILABLE", {
              message: "Gloria authentication unavailable",
            })
          }

          // Better Auth requires a user row; the stable primary key is the
          // Gloria userId. These mandatory name/email fields are synthetic,
          // not a copy of mutable ERP profile data or another login identity.
          const email = `${createHash("sha256").update(userId).digest("hex")}@gloria.invalid`
          try {
            let user = await ctx.context.internalAdapter.findUserById(userId)
            if (!user) {
              try {
                user = await ctx.context.adapter.create({
                  model: "user",
                  data: {
                    id: userId,
                    name: "Gloria Finance",
                    email,
                    emailVerified: false,
                    createdAt: new Date(),
                    updatedAt: new Date(),
                  },
                  forceAllowId: true,
                })
              } catch (error) {
                if (
                  !(error instanceof MongoServerError) ||
                  error.code !== 11000
                ) {
                  throw error
                }
                // A concurrent login may have projected the same immutable ID.
                // Only the exact existing projection is acceptable.
                user = await ctx.context.internalAdapter.findUserById(userId)
              }
            }
            if (!user || user.id !== userId || user.email !== email) {
              throw new Error("Identity projection mismatch")
            }
            const session =
              await ctx.context.internalAdapter.createSession(userId)
            if (!session) throw new Error("Session not created")
            await setSessionCookie(ctx, { session, user })
            return ctx.json({ userId })
          } catch {
            throw new APIError("SERVICE_UNAVAILABLE", {
              message: "Gloria session unavailable",
            })
          }
        }
      ),
    },
  }
}
