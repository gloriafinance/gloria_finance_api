import {
  McpServer,
  type CallToolResult,
  type AuthInfo,
  type ToolAnnotations,
} from "@modelcontextprotocol/server"
import { z } from "zod"
import {
  defineMcpToolRequirement,
  type McpToolRequirement,
} from "../../applications/mcp/AuthorizeMcpTool"
import type { McpGrantReference } from "../../domain/McpGrant"
export type McpToolContext = {
  signal: AbortSignal
  authorizeAdditional(requirement: McpToolRequirement): Promise<boolean>
  progress: (progress: number, total: number) => Promise<void>
}
type Authorize = (
  auth: AuthInfo,
  requirement: McpToolRequirement
) => Promise<McpGrantReference>
type RunAuthorizedTool = (
  work: () => Promise<CallToolResult>
) => Promise<CallToolResult>
type AuditTool = (outcome: "success" | "denied" | "unavailable") => void
export class McpToolDenied extends Error {}
export class McpToolRegistration {
  private constructor(
    readonly name: string,
    readonly requirement: McpToolRequirement,
    private readonly install: (
      server: McpServer,
      auth: AuthInfo,
      authorize: Authorize,
      runAuthorizedTool: RunAuthorizedTool,
      audit: AuditTool,
      lockedResult?: CallToolResult
    ) => void
  ) {
    Object.freeze(this)
  }
  static define<T extends z.ZodObject>(definition: {
    name: string
    description: string
    inputSchema: T
    outputSchema?: z.ZodObject
    annotations?: ToolAnnotations
    _meta?: Readonly<Record<string, unknown>>
    requirement: McpToolRequirement
    execute(
      args: z.output<T>,
      identity: McpGrantReference,
      context: McpToolContext
    ): Promise<CallToolResult>
  }): McpToolRegistration {
    if (
      ["churchId", "userId", "grantId", "clientId"].some((key) =>
        Object.hasOwn(definition.inputSchema.shape, key)
      )
    )
      throw new Error("MCP tool arguments cannot select authorization context")
    const inputSchema = definition.inputSchema.strict()
    const requirement = defineMcpToolRequirement(definition.requirement)
    const { name, description, execute, outputSchema, _meta } = definition
    const annotations =
      definition.annotations && Object.freeze({ ...definition.annotations })
    return new McpToolRegistration(
      name,
      requirement,
      (server, auth, authorize, runAuthorizedTool, audit, lockedResult) => {
        server.registerTool(
          name,
          {
            description,
            inputSchema,
            outputSchema,
            annotations,
            ...(_meta && { _meta }),
          },
          async (args, context) => {
            // A discoverable locked descriptor never runs authorization or
            // business logic. A fresh token is required on a subsequent request.
            if (lockedResult) {
              audit("denied")
              return lockedResult
            }
            try {
              const identity = await authorize(auth, requirement)
              context.mcpReq.signal.throwIfAborted()
              const progressToken = context.mcpReq._meta?.progressToken
              const result = await runAuthorizedTool(() => {
                context.mcpReq.signal.throwIfAborted()
                return execute(args as z.output<T>, identity, {
                  signal: context.mcpReq.signal,
                  authorizeAdditional: async (additional) => {
                    if (!auth.scopes.includes(additional.scope)) return false
                    await authorize(auth, additional)
                    return true
                  },
                  progress: async (progress, total) => {
                    if (progressToken !== undefined)
                      await context.mcpReq.notify({
                        method: "notifications/progress",
                        params: { progressToken, progress, total },
                      })
                  },
                })
              })
              context.mcpReq.signal.throwIfAborted()
              audit(result.isError ? "unavailable" : "success")
              return result
            } catch (error) {
              const denied = error instanceof McpToolDenied
              audit(denied ? "denied" : "unavailable")
              return {
                isError: true,
                content: [
                  {
                    type: "text",
                    text: denied
                      ? "MCP authorization denied"
                      : "MCP operation unavailable",
                  },
                ],
              }
            }
          }
        )
      }
    )
  }
  register(
    server: McpServer,
    auth: AuthInfo,
    authorize: Authorize,
    runAuthorizedTool: RunAuthorizedTool,
    audit: AuditTool,
    lockedResult?: CallToolResult
  ) {
    this.install(
      server,
      auth,
      authorize,
      runAuthorizedTool,
      audit,
      lockedResult
    )
  }
}
export class McpToolRegistry {
  readonly tools: readonly McpToolRegistration[]
  constructor(
    tools: readonly McpToolRegistration[],
    scopes: readonly string[]
  ) {
    if (
      new Set(tools.map((tool) => tool.name)).size !== tools.length ||
      tools.some(
        (tool) =>
          !(tool instanceof McpToolRegistration) ||
          !tool.name ||
          !scopes.includes(tool.requirement.scope)
      )
    )
      throw new Error("Invalid MCP tool registry")
    this.tools = Object.freeze([...tools])
  }
}
