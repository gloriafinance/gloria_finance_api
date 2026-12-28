import { Order, type IRepository } from "@abejarano/ts-mongodb-criteria"
import { McpGrant, McpGrantStatus, isMcpGrantId } from "../../domain/McpGrant"
import { McpAuthorizationError } from "../../domain/exceptions/McpAuthorizationError"
import { ResolveMcpIdentity, type McpIdentity } from "./ResolveMcpIdentity"
const PAGE_SIZE = 20
export type McpConnectionGrant = {
  grantId: string
  clientId: string
  grantedAt: string
  currentChurch: boolean
  scopes: string[]
}
export type McpConnectionGrantPage = {
  identityActive: boolean
  grants: McpConnectionGrant[]
  nextCursor: string | null
}
/** Read the owner's live generations, including revocation-only old assignments. */
export class ListMcpConnections {
  constructor(
    private readonly grants: Pick<IRepository<McpGrant>, "many">,
    private readonly identity: ResolveMcpIdentity
  ) {}
  async execute(
    userId: string,
    after: string | null
  ): Promise<McpConnectionGrantPage> {
    if (after !== null && !isMcpGrantId(after))
      throw new McpAuthorizationError("MCP_INVALID_GRANT_INPUT")
    const before = await this.currentIdentity(userId)
    const grants = await this.grants.many(
      {
        userId,
        status: McpGrantStatus.ACTIVE,
        ...(after !== null ? { grantId: { $gt: after } } : {}),
        // Mongo equality can match arrays. Ownership/state must be exact before limit.
        $expr: {
          $and: [
            { $eq: ["$userId", { $literal: userId }] },
            { $eq: ["$status", McpGrantStatus.ACTIVE] },
          ],
        },
      },
      { sort: Order.asc("grantId"), limit: PAGE_SIZE + 1 }
    )
    let previous = after
    const rows = grants.map((grant): McpConnectionGrant => {
      const data = grant.toPrimitives()
      if (
        data.userId !== userId ||
        data.status !== McpGrantStatus.ACTIVE ||
        !isMcpGrantId(data.grantId) ||
        (previous !== null && data.grantId <= previous) ||
        typeof data.clientId !== "string" ||
        !data.clientId ||
        data.clientId.trim() !== data.clientId ||
        typeof data.churchId !== "string" ||
        !data.churchId ||
        data.churchId.trim() !== data.churchId ||
        !(data.createdAt instanceof Date) ||
        !Number.isFinite(data.createdAt.getTime()) ||
        !(data.updatedAt instanceof Date) ||
        !Number.isFinite(data.updatedAt.getTime()) ||
        data.updatedAt < data.createdAt
      )
        throw new Error("Invalid persisted MCP connection")
      previous = data.grantId
      const currentChurch = before !== null && before.churchId === data.churchId
      if (
        currentChurch &&
        (!data.scopes.every((scope) => typeof scope === "string") ||
          !grant.hasScopes(data.scopes))
      )
        throw new Error("Invalid persisted connection permissions")
      return {
        grantId: data.grantId,
        clientId: data.clientId,
        grantedAt: data.updatedAt.toISOString(),
        currentChurch,
        scopes: currentChurch ? data.scopes : [],
      }
    })
    const current = await this.currentIdentity(userId)
    if (before?.churchId !== current?.churchId)
      throw new Error("MCP identity changed while listing connections")
    const results = rows.slice(0, PAGE_SIZE)
    return {
      identityActive: current !== null,
      grants: results,
      nextCursor:
        rows.length > PAGE_SIZE ? results[PAGE_SIZE - 1]!.grantId : null,
    }
  }
  private async currentIdentity(userId: string): Promise<McpIdentity | null> {
    try {
      return await this.identity.execute(userId)
    } catch (error) {
      if (
        error instanceof McpAuthorizationError &&
        error.name === "MCP_IDENTITY_NOT_ALLOWED"
      )
        return null
      throw error
    }
  }
}
