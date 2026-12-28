export const MCP_BODY_BYTES = 64 * 1024
export const OAUTH_BODY_BYTES = 16 * 1024
export const MCP_BODY_TIMEOUT_MS = 5000
export const MCP_REQUEST_TIMEOUT_MS = 30000

export type McpEndpoint =
  | "mcp"
  | "authorize"
  | "login"
  | "consent"
  | "login-page"
  | "consent-page"
  | "connections-page"
  | "connections-login"
  | "connections-disconnect"
  | "expense-page"
  | "expense-confirm"
  | "expense-cancel"
  | "purchase-page"
  | "purchase-confirm"
  | "purchase-cancel"
  | "income-page"
  | "income-confirm"
  | "income-cancel"
  | "token"
  | "metadata"
  | "blocked"
const LIMITS: Record<McpEndpoint, number> = {
  mcp: 120,
  authorize: 20,
  login: 10,
  consent: 20,
  "login-page": 30,
  "consent-page": 30,
  "connections-page": 30,
  "connections-login": 10,
  "connections-disconnect": 20,
  "expense-page": 30,
  "expense-confirm": 20,
  "expense-cancel": 20,
  "purchase-page": 30,
  "purchase-confirm": 20,
  "purchase-cancel": 20,
  "income-page": 30,
  "income-confirm": 20,
  "income-cancel": 20,
  token: 30,
  metadata: 60,
  blocked: 20,
}
const WINDOW_MS = 60_000
const MAX_BUCKETS = 4096
type Bucket = { count: number; expiresAt: number }
export class McpRateLimit {
  #buckets = new Map<string, Bucket>()
  take(
    endpoint: McpEndpoint,
    kind: "global" | "peer" | "grant",
    key = ""
  ): boolean {
    // Both password entry paths share the same credential attempt budget.
    if (endpoint === "connections-login") endpoint = "login"
    const now = Date.now()
    const id = `${endpoint}:${kind}:${key}`
    let bucket = this.#buckets.get(id)
    if (bucket && bucket.expiresAt <= now) {
      this.#buckets.delete(id)
      bucket = undefined
    }
    if (!bucket) {
      if (this.#buckets.size >= MAX_BUCKETS) {
        for (const [id, value] of this.#buckets)
          if (value.expiresAt <= now) this.#buckets.delete(id)
        if (this.#buckets.size >= MAX_BUCKETS) return false
      }
      bucket = { count: 0, expiresAt: now + WINDOW_MS }
      this.#buckets.set(id, bucket)
    }
    if (bucket.count >= LIMITS[endpoint] * (kind === "global" ? 100 : 1))
      return false
    bucket.count++
    return true
  }
  close() {
    this.#buckets.clear()
  }
}
export class McpHttpInputError extends Error {
  constructor(
    readonly status: 400 | 408 | 413 | 415,
    readonly code: string
  ) {
    super(code)
  }
}
// The SDK helper limits bytes but neither cancels overflow nor imposes a deadline.
export function readMcpBody(request: Request, limit: number): Promise<string>
export function readMcpBody(
  request: Request,
  limit: number,
  binary: true
): Promise<Uint8Array>
export async function readMcpBody(
  request: Request,
  limit: number,
  binary = false
): Promise<string | Uint8Array> {
  const length = request.headers.get("content-length")
  if (length !== null && !/^(0|[1-9]\d*)$/.test(length))
    throw new McpHttpInputError(400, "invalid_request")
  if (length !== null && Number(length) > limit) {
    void request.body?.cancel().catch(() => {})
    throw new McpHttpInputError(413, "payload_too_large")
  }
  const reader = request.body?.getReader()
  if (!reader) {
    if (length !== null && Number(length) !== 0)
      throw new McpHttpInputError(400, "invalid_request")
    return binary ? new Uint8Array() : ""
  }
  let timedOut = false,
    total = 0,
    text = ""
  const chunks: Uint8Array[] = []
  const decoder = new TextDecoder("utf-8", { fatal: true })
  const abort = () => {
    timedOut = true
    void reader.cancel().catch(() => {})
  }
  const timer = setTimeout(abort, MCP_BODY_TIMEOUT_MS)
  request.signal.addEventListener("abort", abort, { once: true })
  if (request.signal.aborted) abort()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (timedOut) throw new McpHttpInputError(408, "request_timeout")
      if (done) break
      total += value.byteLength
      if (total > limit) {
        void reader.cancel().catch(() => {})
        throw new McpHttpInputError(413, "payload_too_large")
      }
      if (binary) chunks.push(value)
      else text += decoder.decode(value, { stream: true })
    }
    if (length !== null && Number(length) !== total)
      throw new McpHttpInputError(400, "invalid_request")
    return binary ? Buffer.concat(chunks, total) : text + decoder.decode()
  } catch (error) {
    if (error instanceof McpHttpInputError) throw error
    void reader.cancel().catch(() => {})
    throw new McpHttpInputError(
      timedOut ? 408 : 400,
      timedOut ? "request_timeout" : "invalid_request"
    )
  } finally {
    clearTimeout(timer)
    request.signal.removeEventListener("abort", abort)
    reader.releaseLock()
  }
}
