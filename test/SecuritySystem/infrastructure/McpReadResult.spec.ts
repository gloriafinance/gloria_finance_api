import { describe, expect, it } from "bun:test"
import { z } from "zod"
import {
  mcpReadResult,
  MCP_READ_RESULT_BYTES,
} from "@/SecuritySystem/infrastructure/mcp/McpReadResult"

const schema = z.strictObject({ value: z.string() })
const bytes = (value: unknown) =>
  Buffer.byteLength(JSON.stringify(value), "utf8")

describe("MCP bounded atomic read result", () => {
  it("enforces the actual JSON of both payload copies at the 64 KiB boundary", () => {
    const overhead = bytes(mcpReadResult(schema, { value: "" }))
    const size = Math.floor((MCP_READ_RESULT_BYTES - overhead) / 2)
    const value = "a".repeat(size)
    const complete = mcpReadResult(schema, { value })
    expect(complete.isError).not.toBe(true)
    expect(complete.structuredContent).toEqual({ value })
    expect(complete.content).toEqual([
      { type: "text", text: JSON.stringify({ value }) },
    ])
    expect(bytes(complete)).toBeLessThanOrEqual(MCP_READ_RESULT_BYTES)
    expect(MCP_READ_RESULT_BYTES - bytes(complete)).toBeLessThan(2)
    const overflow = mcpReadResult(schema, { value: value + "a" })
    expect(overflow.isError).toBe(true)
    expect(overflow.structuredContent).toBeUndefined()
    expect(JSON.stringify(overflow)).toContain("64 KiB")
    expect(JSON.stringify(overflow)).not.toContain(value)
  })

  it("counts real UTF-8 and JSON escapes, rejects the complete result instead of truncating", () => {
    const value = 'é"\\😀'.repeat(5000)
    expect(Buffer.byteLength(JSON.stringify({ value }), "utf8")).toBeLessThan(
      MCP_READ_RESULT_BYTES
    )
    const result = mcpReadResult(schema, { value })
    expect(result.isError).toBe(true)
    expect(result.structuredContent).toBeUndefined()
    expect(result.content).toEqual([
      {
        type: "text",
        text: "MCP read result exceeds 64 KiB; no partial data returned. Use a narrower period or smaller page where supported.",
      },
    ])
    expect(() =>
      mcpReadResult(schema, { value: "ok", internalId: "must-not-return" })
    ).toThrow()
  })
})
