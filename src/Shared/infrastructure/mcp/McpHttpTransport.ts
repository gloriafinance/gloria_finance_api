import {
  createMcpHandler,
  type McpServerFactory,
} from "@modelcontextprotocol/server"

export const MCP_HTTP_PATH = "/mcp"

type McpHttpTransport = {
  fetch(request: Request, next: () => Promise<Response>): Promise<Response>
  close(): Promise<void>
}

export function createMcpHttpTransport(
  factory: McpServerFactory
): McpHttpTransport {
  const handler = createMcpHandler(factory, {
    legacy: "stateless",
  })

  return {
    fetch(request, next) {
      if (new URL(request.url).pathname !== MCP_HTTP_PATH) return next()
      return handler.fetch(request)
    },
    close: handler.close,
  }
}
