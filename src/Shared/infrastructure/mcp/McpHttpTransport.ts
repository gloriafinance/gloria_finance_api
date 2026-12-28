import {
  createMcpHandler,
  type McpServerFactory,
  type McpHandlerRequestOptions,
} from "@modelcontextprotocol/server"

export const MCP_HTTP_PATH = "/mcp"

type McpHttpTransport = {
  fetch(
    request: Request,
    next: () => Promise<Response>,
    options?: McpHandlerRequestOptions
  ): Promise<Response>
  close(): Promise<void>
}

export function createMcpHttpTransport(
  factory: McpServerFactory,
  maxRequestBodySize?: number
): McpHttpTransport {
  const handler = createMcpHandler(factory, {
    legacy: "stateless",
    maxRequestBodySize,
  })

  return {
    fetch(request, next, options) {
      if (new URL(request.url).pathname !== MCP_HTTP_PATH) return next()
      return handler.fetch(request, options)
    },
    close: handler.close,
  }
}
