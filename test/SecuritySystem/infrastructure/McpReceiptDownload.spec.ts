import { describe, expect, it, mock } from "bun:test"
import {
  McpReceiptDownload,
  mcpReceiptFileInput,
} from "@/SecuritySystem/infrastructure/mcp/McpReceiptDownload"

const reference = {
  download_url:
    "https://sdmntpreastus3.oaiusercontent.com/file?secret=never-echo",
  file_id: "file_private",
  mime_type: "image/png",
  file_name: "private.png",
}
const image = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4])
const signal = new AbortController().signal
function fixture(
  addresses = ["8.8.8.8"],
  overrides: {
    statusCode?: number
    headers?: Record<string, string>
    chunks?: Uint8Array[]
  } = {}
) {
  const resolve = mock(
    async (_hostname: string, _signal: AbortSignal) => addresses
  )
  const destroy = mock(() => {})
  const get = mock(
    async (_url: URL, _address: string, _signal: AbortSignal) => ({
      statusCode: overrides.statusCode ?? 200,
      headers: overrides.headers ?? {
        "content-type": "image/png",
        "content-length": String(image.length),
      },
      body: (async function* () {
        for (const chunk of overrides.chunks ?? [image]) yield chunk
      })(),
      destroy,
    })
  )
  return {
    download: new McpReceiptDownload([], resolve, get),
    resolve,
    get,
    destroy,
  }
}
describe("MCP receipt downloader", () => {
  it("uses exact host, pinned public IPv4 and returns unchanged bytes without original filename", async () => {
    const f = fixture()
    const file = await f.download.download(reference, signal)
    expect(f.resolve.mock.calls[0]?.[0]).toBe(
      "sdmntpreastus3.oaiusercontent.com"
    )
    expect(f.get.mock.calls[0]?.[1]).toBe("8.8.8.8")
    expect(file.name).toBe("receipt.png")
    expect(file.type).toBe("image/png")
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(image)
    expect(f.destroy).toHaveBeenCalledTimes(1)
  })
  it("rejects credentials, non-HTTPS/443, unknown hostname and suffix wildcard before DNS or HTTP", async () => {
    const f = fixture()
    for (const url of [
      "http://sdmntpreastus3.oaiusercontent.com/file",
      "https://sdmntpreastus3.oaiusercontent.com:444/file",
      "https://user:pass@sdmntpreastus3.oaiusercontent.com/file",
      "https://sdmntpreastus3.oaiusercontent.com.evil.invalid/file",
      "https://fake.blob.core.windows.net/file",
      "https://127.0.0.1/file",
      "https://sdmntpreastus3.oaiusercontent.com/file#fragment",
    ])
      await expect(
        f.download.download({ ...reference, download_url: url }, signal)
      ).rejects.toThrow("Receipt attachment unavailable")
    expect(f.resolve).not.toHaveBeenCalled()
    expect(f.get).not.toHaveBeenCalled()
    expect(() => new McpReceiptDownload(["*.blob.core.windows.net"])).toThrow()
  })
  it("rejects private, special, mapped IPv6 and mixed DNS answers", async () => {
    for (const addresses of [
      [],
      ["127.0.0.1"],
      ["169.254.169.254"],
      ["10.0.0.1"],
      ["192.168.1.1"],
      ["172.16.0.1"],
      ["100.64.0.1"],
      ["198.18.0.1"],
      ["192.0.2.1"],
      ["::ffff:127.0.0.1"],
      ["8.8.8.8", "10.0.0.1"],
    ]) {
      const f = fixture(addresses)
      await expect(f.download.download(reference, signal)).rejects.toThrow()
      expect(f.get).not.toHaveBeenCalled()
    }
  })
  it("rejects redirects, encoding, excessive/truncated body and MIME/signature mismatch", async () => {
    for (const bad of [
      { statusCode: 302, headers: { location: "https://unknown.invalid" } },
      { headers: { "content-type": "image/png", "content-encoding": "gzip" } },
      {
        headers: {
          "content-type": "image/png",
          "content-length": String(10 * 1024 * 1024 + 1),
        },
      },
      { headers: { "content-type": "image/png", "content-length": "200" } },
      {
        headers: { "content-type": "image/png" },
        chunks: [image, new Uint8Array(10 * 1024 * 1024)],
      },
      { headers: { "content-type": "image/jpeg" } },
      {
        headers: { "content-type": "image/png" },
        chunks: [new Uint8Array([1, 2, 3])],
      },
    ]) {
      const f = fixture(undefined, bad)
      await expect(f.download.download(reference, signal)).rejects.toThrow()
      expect(f.get).toHaveBeenCalledTimes(1)
      expect(f.destroy).toHaveBeenCalledTimes(1)
    }
  })
  it("aborts before any IO; accepts only exact file fields", async () => {
    const f = fixture()
    const abort = new AbortController()
    abort.abort()
    await expect(f.download.download(reference, abort.signal)).rejects.toThrow()
    expect(f.resolve).not.toHaveBeenCalled()
    expect(f.get).not.toHaveBeenCalled()
    expect(
      mcpReceiptFileInput.safeParse({ ...reference, injected: "bad" }).success
    ).toBe(false)
    expect(mcpReceiptFileInput.safeParse({ file_id: "id" }).success).toBe(false)
  })
})
