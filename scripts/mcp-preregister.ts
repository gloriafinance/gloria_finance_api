import { open, readFile } from "node:fs/promises"
import { createInterface } from "node:readline/promises"
import { Writable } from "node:stream"
import { MongoClientFactory } from "@abejarano/ts-mongodb-criteria"
import { McpSecurity } from "@/SecuritySystem/infrastructure/oauth/McpSecurity"
import { z } from "zod"
import {
  mcpClientRegistrationSchema,
  mcpClientScopeUpdateSchema,
} from "@/SecuritySystem/infrastructure/oauth/McpOAuthConfig"
import { readMcpOAuthConfig } from "@/SecuritySystem/infrastructure/mcp/McpRuntime"

export async function preregisterMcpClient(
  requestFile: string,
  resultFile: string,
  credentials: { email: string; password: string }
): Promise<void> {
  const config = readMcpOAuthConfig()
  const request = z
    .union([mcpClientRegistrationSchema, mcpClientScopeUpdateSchema])
    .safeParse(JSON.parse(await readFile(requestFile, "utf8")))
  if (!request.success) throw new Error("Invalid MCP registration request")
  // Refuse existing paths (including symlinks); reserve the private destination
  // before creating an OAuth client whose secret cannot be retrieved again.
  const file = await open(resultFile, "wx", 0o600)
  let security: McpSecurity | undefined
  try {
    security = await McpSecurity.open(config)
    const login = await security.login(credentials)
    if (!login.ok) throw new Error("Gloria operator authentication failed")
    const headers = new Headers({
      cookie: login.headers
        .getSetCookie()
        .map((value) => value.split(";")[0])
        .join("; "),
    })
    const registered =
      request.data.kind === "host-scope-update"
        ? await security.extendHostScopes(headers, request.data)
        : await security.preregister(headers, request.data)
    await file.writeFile(JSON.stringify(registered, null, 2) + "\n")
    await file.sync()
  } finally {
    try {
      await file.close()
    } finally {
      try {
        await security?.close()
      } finally {
        await MongoClientFactory.closeClient()
      }
    }
  }
}

async function main() {
  const [requestFile, resultFile, ...extra] = process.argv.slice(2)
  if (
    !requestFile ||
    !resultFile ||
    extra.length ||
    !process.stdin.isTTY ||
    !process.stderr.isTTY
  ) {
    throw new Error(
      "Usage: bun scripts/mcp-preregister.ts <request.json> <private-result.json> (interactive TTY required)"
    )
  }
  let hidden = false
  const output = new Writable({
    write(chunk, _encoding, callback) {
      if (!hidden) process.stderr.write(chunk)
      callback()
    },
  })
  const io = createInterface({ input: process.stdin, output, terminal: true })
  const abort = new AbortController()
  io.on("SIGINT", () => abort.abort())
  // Readline uses raw terminal mode for the hidden answer and restores
  // terminal state on close; never accept a password via argv or shell env.
  try {
    const email = await io.question("Gloria operator email: ", {
      signal: abort.signal,
    })
    process.stderr.write("Gloria operator password: ")
    hidden = true
    const password = await io.question("", { signal: abort.signal })
    hidden = false
    process.stderr.write("\n")
    io.close()
    await preregisterMcpClient(requestFile, resultFile, { email, password })
    process.stderr.write(
      "MCP client operation completed; result stored in the private result file.\n"
    )
  } finally {
    io.close()
    output.end()
  }
}

if (import.meta.main) {
  try {
    await main()
  } catch {
    // Never print raw SDK, database, JSON parser, or credential diagnostics.
    process.stderr.write(
      "MCP preregistration failed. Check configuration, operator authorization, request JSON and exclusive result path.\n"
    )
    process.exitCode = 1
  }
}
