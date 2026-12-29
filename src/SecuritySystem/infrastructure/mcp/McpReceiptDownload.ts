import { Resolver } from "node:dns/promises"
import { request } from "node:https"
import { isIPv4 } from "node:net"
import { checkServerIdentity } from "node:tls"
import { z } from "zod"
import { GenericException } from "@/Shared/domain"
import { matchesMcpReceiptMedia } from "./McpReceiptMedia"

export const mcpReceiptFileInput = z.strictObject({
  download_url: z.string(),
  file_id: z.string(),
  mime_type: z.string().optional(),
  file_name: z.string().optional(),
})
export type ReceiptReference = z.output<typeof mcpReceiptFileInput>
const MAX_RECEIPT_BYTES = 10 * 1024 * 1024
const TIMEOUT_MS = 15000
const observedHosts = [
  "sdmntpreastus3.oaiusercontent.com",
  "oaisdmntprwestus3x01.blob.core.windows.net",
]
const exactHost =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/
const extensions: Readonly<Record<string, string>> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
}

function unavailable() {
  return new GenericException("Receipt attachment unavailable")
}

// Resolve IPv4 only. Fail closed on the special/private/link-local/reserved
// ranges and on mixed DNS results. No fallback to a new DNS lookup.
function isPublicIPv4(address: string): boolean {
  if (!isIPv4(address)) return false
  const [a, b, c] = address.split(".").map(Number) as [
    number,
    number,
    number,
    number,
  ]
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 &&
      (b === 168 ||
        (b === 0 && (c === 0 || c === 2)) ||
        (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  )
}

type ReceiptResponse = {
  statusCode?: number
  headers: Record<string, string | string[] | undefined>
  body: AsyncIterable<Uint8Array>
  destroy(): void
}
type Resolve = (hostname: string, signal: AbortSignal) => Promise<string[]>
type RequestPinned = (
  url: URL,
  address: string,
  signal: AbortSignal
) => Promise<ReceiptResponse>

async function resolvePublicIPv4(
  hostname: string,
  signal: AbortSignal
): Promise<string[]> {
  signal.throwIfAborted()
  const resolver = new Resolver()
  const cancel = () => resolver.cancel()
  signal.addEventListener("abort", cancel, { once: true })
  try {
    const addresses = await resolver.resolve4(hostname)
    signal.throwIfAborted()
    return addresses
  } finally {
    signal.removeEventListener("abort", cancel)
  }
}

// Connect to the *literal validated IP*. The original host remains the TLS
// SNI/certificate identity and HTTP Host; the connection never resolves it.
// The public adapter rejects non-default ports before invoking this transport.
export const requestPinnedReceipt: RequestPinned = (url, address, signal) =>
  new Promise((resolve, reject) => {
    const outgoing = request(
      {
        protocol: "https:",
        hostname: address,
        port: Number(url.port || 443),
        servername: url.hostname,
        method: "GET",
        path: url.pathname + url.search,
        headers: { Host: url.hostname, "Accept-Encoding": "identity" },
        agent: false,
        rejectUnauthorized: true,
        checkServerIdentity: (_name, cert) =>
          checkServerIdentity(url.hostname, cert),
        signal,
      },
      (response) => {
        resolve({
          statusCode: response.statusCode,
          headers: response.headers,
          body: response,
          destroy: () => response.destroy(),
        })
      }
    )
    outgoing.once("error", reject)
    outgoing.end()
  })

export class McpReceiptDownload {
  private readonly hosts: ReadonlySet<string>

  constructor(
    additionalHosts: string[] = [],
    private readonly resolve: Resolve = resolvePublicIPv4,
    private readonly get: RequestPinned = requestPinnedReceipt
  ) {
    if (
      additionalHosts.some(
        (host) => host.length > 253 || !exactHost.test(host) || isIPv4(host)
      )
    )
      throw new Error("Invalid MCP receipt download hosts")
    this.hosts = new Set([...observedHosts, ...additionalHosts])
  }

  static configured() {
    const configured = process.env.MCP_RECEIPT_DOWNLOAD_HOSTS
    return new McpReceiptDownload(configured ? configured.split(",") : [])
  }

  async download(
    file: ReceiptReference,
    callerSignal: AbortSignal
  ): Promise<File> {
    const deadline = AbortSignal.any([
      callerSignal,
      AbortSignal.timeout(TIMEOUT_MS),
    ])
    let response: ReceiptResponse | undefined
    try {
      deadline.throwIfAborted()
      if (file.download_url.length > 8192) throw unavailable()
      const url = new URL(file.download_url)
      if (
        url.protocol !== "https:" ||
        url.port ||
        url.username ||
        url.password ||
        url.hash ||
        !this.hosts.has(url.hostname)
      )
        throw unavailable()
      const addresses = await this.resolve(url.hostname, deadline)
      if (
        !addresses.length ||
        addresses.some((address) => !isPublicIPv4(address))
      )
        throw unavailable()
      deadline.throwIfAborted()
      response = await this.get(url, addresses[0]!, deadline)
      if (response.statusCode !== 200) throw unavailable()
      const encoding = response.headers["content-encoding"]
      if (encoding !== undefined && encoding !== "identity") throw unavailable()
      const rawLength = response.headers["content-length"]
      if (
        rawLength !== undefined &&
        (typeof rawLength !== "string" ||
          !/^\d+$/.test(rawLength) ||
          Number(rawLength) > MAX_RECEIPT_BYTES)
      )
        throw unavailable()
      const rawType = response.headers["content-type"]
      const type =
        typeof rawType === "string"
          ? rawType.split(";")[0]!.trim().toLowerCase()
          : ""
      if (
        !Object.hasOwn(extensions, type) ||
        (file.mime_type !== undefined && file.mime_type.toLowerCase() !== type)
      )
        throw unavailable()
      const chunks: Uint8Array[] = []
      let size = 0
      for await (const chunk of response.body) {
        deadline.throwIfAborted()
        size += chunk.byteLength
        if (size > MAX_RECEIPT_BYTES) throw unavailable()
        chunks.push(chunk)
      }
      deadline.throwIfAborted()
      if (!size || (rawLength !== undefined && Number(rawLength) !== size))
        throw unavailable()
      const bytes = Buffer.concat(chunks, size)
      if (!matchesMcpReceiptMedia(type, bytes.subarray(0, 12)))
        throw unavailable()
      // Copy the original bytes, not an image conversion. A fixed sanitized
      // filename prevents external filenames or IDs from reaching storage/logs.
      return new File([new Uint8Array(bytes)], "receipt." + extensions[type], {
        type,
      })
    } catch {
      // Never propagate a URL-bearing DNS, TLS or HTTP exception.
      throw unavailable()
    } finally {
      response?.destroy()
    }
  }
}
