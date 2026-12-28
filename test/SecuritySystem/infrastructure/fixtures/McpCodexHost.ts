import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

type RpcReply = { id?: number; result?: unknown; error?: { code: number } }

/** Opt-in real Codex process, with no ambient user credentials or model API. */
export async function localCodex(
  resource: string,
  clientId: string,
  callbackPort: number,
  ca: string
) {
  const binary = process.env.MCP_CODEX_BIN
  if (!binary) throw new Error("MCP_CODEX_BIN required")
  const directory = await mkdtemp(join(tmpdir(), "gloria-codex-host-"))
  let denied = 0
  const trap = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    // All destinations other than loopback are directed to this rejecting
    // proxy. The inert model and ChatGPT endpoints are also local here.
    fetch: () => {
      denied++
      return new Response(null, { status: 503 })
    },
  })
  const proxy = "http://127.0.0.1:" + trap.port
  const caFile = join(directory, "ca.pem")
  async function close() {
    await trap.stop(true)
    await rm(directory, { recursive: true, force: true })
  }
  try {
    await writeFile(caFile, ca)
    await writeFile(
      join(directory, "config.toml"),
      [
        'mcp_oauth_credentials_store = "file"',
        "check_for_update_on_startup = false",
        'approval_policy = "never"',
        'sandbox_mode = "read-only"',
        'model_provider = "local-disabled-inference"',
        "chatgpt_base_url = " + JSON.stringify(proxy + "/backend-api"),
        "[model_providers.local-disabled-inference]",
        'name = "Local disabled inference"',
        "base_url = " + JSON.stringify(proxy + "/v1"),
        'wire_api = "responses"',
        "requires_openai_auth = false",
        "supports_websockets = false",
        "[features]",
        "plugins = false",
        "remote_plugin = false",
        "plugin_sharing = false",
        "api_key_model_discovery = false",
        "skill_mcp_dependency_install = false",
        "[analytics]",
        "enabled = false",
        "[mcp_servers.gloria]",
        "url = " + JSON.stringify(resource),
        "[mcp_servers.gloria.oauth]",
        "client_id = " + JSON.stringify(clientId),
        "callback_port = " + callbackPort,
        "callback_url = " +
          JSON.stringify("http://127.0.0.1:" + callbackPort + "/callback"),
        "",
      ].join("\n"),
      { mode: 0o600 }
    )
  } catch (error) {
    await close()
    throw error
  }
  return {
    directory,
    close,
    checkNetwork() {
      if (denied) throw new Error("Unexpected provider request blocked locally")
    },
    spawn(args: string[]) {
      return Bun.spawn([binary, ...args], {
        cwd: directory,
        env: {
          PATH: "/usr/bin:/bin",
          HOME: directory,
          CODEX_HOME: directory,
          XDG_CONFIG_HOME: directory,
          XDG_DATA_HOME: directory,
          XDG_CACHE_HOME: directory,
          XDG_RUNTIME_DIR: directory,
          TMPDIR: directory,
          SSL_CERT_FILE: caFile,
          HTTP_PROXY: proxy,
          HTTPS_PROXY: proxy,
          ALL_PROXY: proxy,
          NO_PROXY: "127.0.0.1,localhost",
          http_proxy: proxy,
          https_proxy: proxy,
          all_proxy: proxy,
          no_proxy: "127.0.0.1,localhost",
          RUST_LOG: "error",
        },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      })
    },
  }
}
export async function hostLines(
  stream: ReadableStream<Uint8Array>,
  onLine: (line: string) => void
) {
  const reader = stream.getReader(),
    decoder = new TextDecoder()
  let pending = ""
  try {
    for (;;) {
      const { value, done } = await reader.read()
      pending += decoder.decode(value, { stream: !done })
      const lines = pending.split("\n")
      pending = lines.pop() ?? ""
      for (const line of lines) onLine(line)
      if (done) break
    }
    if (pending) onLine(pending)
  } finally {
    reader.releaseLock()
  }
}
export async function waitHost<T>(
  work: () => T | undefined,
  message: string
): Promise<T> {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    const value = work()
    if (value !== undefined) return value
    await Bun.sleep(50)
  }
  throw new Error(message)
}
export async function codexRpc(
  host: Awaited<ReturnType<typeof localCodex>>,
  work: (
    rpc: (method: string, params: object) => Promise<RpcReply>
  ) => Promise<void>
) {
  const child = host.spawn(["app-server", "--strict-config", "--stdio"])
  const results = new Map<number, RpcReply>()
  let id = 0
  const output = hostLines(child.stdout, (line) => {
    const reply = JSON.parse(line) as RpcReply
    if (typeof reply.id === "number") results.set(reply.id, reply)
  })
  const diagnostics = hostLines(child.stderr, () => {})
  async function rpc(method: string, params: object) {
    const current = ++id
    child.stdin.write(JSON.stringify({ id: current, method, params }) + "\n")
    await child.stdin.flush()
    return waitHost(() => results.get(current), "Codex RPC timeout: " + method)
  }
  try {
    const init = await rpc("initialize", {
      clientInfo: { name: "gloria-synthetic-fixture", version: "1" },
      capabilities: { experimentalApi: true },
    })
    if (!init.result || init.error)
      throw new Error("Codex initialization failed")
    child.stdin.write(JSON.stringify({ method: "initialized" }) + "\n")
    await child.stdin.flush()
    await work(rpc)
  } finally {
    child.kill()
    await child.exited
    await Promise.all([output, diagnostics])
  }
}
