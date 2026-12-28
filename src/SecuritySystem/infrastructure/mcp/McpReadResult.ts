import type { CallToolResult } from "@modelcontextprotocol/server"
import type { z } from "zod"

export const MCP_READ_RESULT_BYTES = 64 * 1024

// A read result is atomic: project/validate the whole DTO, then measure its
// actual JSON CallToolResult (both structuredContent and legacy text), not
// raw source records or just one copy. Never truncate or return partial sums.
export function mcpReadResult(
  schema: z.ZodObject,
  projection: unknown
): CallToolResult {
  const data = schema.parse(projection)
  const result: CallToolResult = {
    structuredContent: data,
    content: [{ type: "text", text: JSON.stringify(data) }],
  }
  if (
    Buffer.byteLength(JSON.stringify(result), "utf8") > MCP_READ_RESULT_BYTES
  ) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: "MCP read result exceeds 64 KiB; no partial data returned. Use a narrower period or smaller page where supported.",
        },
      ],
    }
  }
  return result
}
