import { afterEach, describe, expect, it } from "bun:test"
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client"
import {
  CLIENT_CAPABILITIES_META_KEY,
  McpServer,
  PROTOCOL_VERSION_META_KEY,
  type McpRequestContext,
} from "@modelcontextprotocol/server"
import { z } from "zod"
import { ChurchBankingWebhookBunAdapter } from "@/Webhook/infrastructure/http/ChurchBankingWebhookBun.adapter"
import { createMcpHttpTransport } from "@/Shared/infrastructure/mcp/McpHttpTransport"

const MODERN_VERSION = "2026-07-28"
const LEGACY_VERSION = "2025-11-25"
const TOOL_NAME = "get_church_context"
const FIXTURE = { name: "Synthetic church", churchId: "synthetic-fixture" }

type Era = McpRequestContext["era"]

async function startTestServer() {
  const eras: Era[] = []
  let executions = 0
  let releaseProgress = () => {}
  const progressGate = new Promise<void>((resolve) => {
    releaseProgress = resolve
  })
  const transport = createMcpHttpTransport(({ era }) => {
    eras.push(era)
    const server = new McpServer({ name: "test-mcp", version: "1.0.0" })
    server.registerTool(
      TOOL_NAME,
      {
        inputSchema: z.strictObject({}),
        outputSchema: z.strictObject({
          name: z.string(),
          churchId: z.string(),
        }),
        annotations: { readOnlyHint: true },
      },
      async (_args, context) => {
        executions++
        const progressToken = context.mcpReq._meta?.progressToken
        if (progressToken !== undefined) {
          await context.mcpReq.notify({
            method: "notifications/progress",
            params: { progressToken, progress: 1, total: 2 },
          })
          await progressGate
        }
        return {
          content: [{ type: "text", text: JSON.stringify(FIXTURE) }],
          structuredContent: FIXTURE,
        }
      }
    )
    return server
  })

  const adapter = new ChurchBankingWebhookBunAdapter({
    beforeFetch: (request, _server, next) => transport.fetch(request, next),
    websocket: { message() {} },
  })
  const app = adapter.createApp()
  const ephemeral = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(),
  })
  const port = ephemeral.port
  await ephemeral.stop(true)
  app.set?.("hostname", "127.0.0.1")
  adapter.configure(app, port)
  app.post("/mcp/other", (req, res) => res.json(req.body))
  const server = adapter.listen(app, port, () => {})
  return {
    url: new URL(`http://127.0.0.1:${port}/mcp`),
    eras,
    get executions() {
      return executions
    },
    releaseProgress,
    async close() {
      releaseProgress()
      await transport.close()
      server.close()
    },
  }
}

function modernRequest(
  url: URL,
  method: string,
  params: Record<string, unknown> & { _meta?: Record<string, unknown> } = {},
  version = MODERN_VERSION
) {
  return fetch(url, {
    signal: AbortSignal.timeout(3000),
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": version,
      "Mcp-Method": method,
      ...(method === "tools/call" ? { "Mcp-Name": TOOL_NAME } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          [PROTOCOL_VERSION_META_KEY]: version,
          [CLIENT_CAPABILITIES_META_KEY]: {},
          ...(params._meta ?? {}),
        },
      },
    }),
  })
}

describe("McpHttpTransport through the Bun WebSocket adapter", () => {
  let server: Awaited<ReturnType<typeof startTestServer>> | undefined
  afterEach(async () => {
    await server?.close()
    server = undefined
  })

  for (const version of [LEGACY_VERSION, MODERN_VERSION]) {
    it(`lists and calls a synthetic read-only tool using MCP ${version}`, async () => {
      server = await startTestServer()
      const client = new Client(
        { name: "test-client", version: "1.0.0" },
        {
          supportedProtocolVersions: [version],
          versionNegotiation: {
            mode: version === MODERN_VERSION ? { pin: version } : "legacy",
          },
        }
      )
      const clientTransport = new StreamableHTTPClientTransport(server.url)
      try {
        await client.connect(clientTransport)
        const list = await client.listTools()
        expect(list.tools.map((tool) => tool.name)).toEqual([TOOL_NAME])
        const result = await client.callTool({ name: TOOL_NAME, arguments: {} })
        expect(result.isError).not.toBe(true)
        expect(result.structuredContent).toEqual(FIXTURE)
        expect(server.executions).toBe(1)
        const invalidCall = await client.callTool({
          name: TOOL_NAME,
          arguments: { churchId: "another-church" },
        })
        expect(invalidCall.isError).toBe(true)
        expect(server.executions).toBe(1)
        expect(new Set(server.eras)).toEqual(
          new Set([version === MODERN_VERSION ? "modern" : "legacy"])
        )
      } finally {
        await client.close()
      }
    })
  }

  it("rejects unsolicited churchId without executing the tool", async () => {
    server = await startTestServer()
    const response = await modernRequest(server.url, "tools/call", {
      name: TOOL_NAME,
      arguments: { churchId: "another-church" },
    })
    expect(response.status).toBe(200)
    const body = (await response.json()) as { result: { isError: boolean } }
    expect(body.result.isError).toBe(true)
    expect(server.executions).toBe(0)
  })

  it("passes non-MCP requests to the original HTTP pipeline intact", async () => {
    server = await startTestServer()
    const response = await fetch(new URL("/mcp/other", server.url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ data: "untouched" }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: "untouched" })
    expect(server.eras).toEqual([])
  })

  it("preserves streamed modern progress before the tool has completed", async () => {
    server = await startTestServer()
    const response = await modernRequest(server.url, "tools/call", {
      name: TOOL_NAME,
      arguments: {},
      _meta: { progressToken: "test-progress" },
    })
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toContain("text/event-stream")
    const reader = response.body?.getReader()
    if (!reader) throw new Error("Expected a streaming response")
    const decoder = new TextDecoder()
    try {
      let text = ""
      while (!text.includes("notifications/progress")) {
        const chunk = await reader.read()
        if (chunk.done) throw new Error("Stream closed before progress")
        text += decoder.decode(chunk.value, { stream: true })
      }
      expect(text).toContain("test-progress")
      expect(text).not.toContain("Synthetic church")
      server.releaseProgress()
      while (true) {
        const chunk = await reader.read()
        if (chunk.done) break
        text += decoder.decode(chunk.value, { stream: true })
      }
      expect(text).toContain("Synthetic church")
      expect(server.executions).toBe(1)
    } finally {
      server.releaseProgress()
      await reader.cancel()
    }
  })

  it("returns protocol errors for invalid requests and unsupported methods", async () => {
    server = await startTestServer()
    const unsupported = await modernRequest(
      server.url,
      "tools/list",
      {},
      "2099-01-01"
    )
    expect(unsupported.status).toBe(400)
    expect(await unsupported.json()).toMatchObject({ error: { code: -32022 } })
    const unknownMethod = await modernRequest(server.url, "unsupported/method")
    expect(unknownMethod.status).toBe(404)
    expect(await unknownMethod.json()).toMatchObject({
      error: { code: -32601 },
    })
    const invalidJson = await fetch(server.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: "{",
    })
    expect(invalidJson.status).toBe(400)
    const get = await fetch(server.url, {
      headers: { accept: "text/event-stream" },
    })
    expect(get.status).toBe(405)
    const deletion = await fetch(server.url, { method: "DELETE" })
    expect(deletion.status).toBe(405)
    expect(server.executions).toBe(0)
  })
})
