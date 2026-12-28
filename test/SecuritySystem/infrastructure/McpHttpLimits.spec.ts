import { describe, expect, it } from "bun:test"
import {
  McpRateLimit,
  readMcpBody,
} from "@/SecuritySystem/infrastructure/mcp/McpHttpLimits"

describe("MCP native inbound limits", () => {
  it("bounds rate state without discarding live peer/grant buckets and clears on close", () => {
    const rate = new McpRateLimit()
    for (let index = 0; index < 10; index++)
      expect(rate.take("login", "peer", "same")).toBe(true)
    expect(rate.take("login", "peer", "same")).toBe(false)
    expect(rate.take("connections-login", "peer", "same")).toBe(false)
    let accepted = 0
    for (let index = 0; index < 4095; index++)
      if (rate.take("mcp", "grant", `synthetic-${index}`)) accepted++
    expect(accepted).toBe(4095)
    expect(rate.take("mcp", "grant", "new")).toBe(false)
    expect(rate.take("mcp", "grant", "synthetic-0")).toBe(true)
    expect(rate.take("login", "peer", "same")).toBe(false)
    rate.close()
    expect(rate.take("login", "peer", "same")).toBe(true)
  })
  it("cancels a chunked payload on actual byte overflow without consuming the rest", async () => {
    let cancelled = false
    const request = new Request("https://synthetic.example/mcp", {
      method: "POST",
      body: new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.enqueue(new Uint8Array(9))
        },
        cancel() {
          cancelled = true
        },
      }),
    })
    await expect(readMcpBody(request, 16)).rejects.toMatchObject({
      status: 413,
    })
    expect(cancelled).toBe(true)
  })
  it("cancels an incomplete body at the absolute deadline", async () => {
    let cancelled = false
    const request = new Request("https://synthetic.example/mcp", {
      method: "POST",
      body: new ReadableStream<Uint8Array>({
        cancel() {
          cancelled = true
        },
      }),
    })
    await expect(readMcpBody(request, 16)).rejects.toMatchObject({
      status: 408,
    })
    expect(cancelled).toBe(true)
  }, 7000)
  it("cancels on request abort and rejects malformed UTF-8", async () => {
    let cancelled = false
    const controller = new AbortController()
    const request = new Request("https://synthetic.example/mcp", {
      method: "POST",
      body: new ReadableStream<Uint8Array>({
        cancel() {
          cancelled = true
        },
      }),
      signal: controller.signal,
    })
    const pending = readMcpBody(request, 16)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ status: 408 })
    expect(cancelled).toBe(true)
    const invalid = new Request("https://synthetic.example/mcp", {
      method: "POST",
      body: new Uint8Array([0xff]),
    })
    await expect(readMcpBody(invalid, 16)).rejects.toMatchObject({
      status: 400,
    })
  })
})
