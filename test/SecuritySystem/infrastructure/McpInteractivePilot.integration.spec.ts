import { describe, expect, it } from "bun:test"
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

const suite =
  process.env.MCP_INTERACTIVE_PILOT_TEST === "1" ? describe : describe.skip

suite("isolated interactive MCP pilot", () => {
  it.each([
    ["SIGTERM", false],
    ["SIGINT", true],
  ] as const)(
    "exits and cleans its processes on %s at a pending prompt",
    async (signal, callbackPrompt) => {
      const dir = await mkdtemp(join(tmpdir(), "gloria-pilot-signal-test-"))
      const workspace = join(dir, "work")
      await mkdir(workspace)
      const child = Bun.spawn(
        [
          process.execPath,
          "--no-env-file",
          new URL("./fixtures/McpInteractivePilot.ts", import.meta.url).pathname,
        ],
        {
          env: {
            PATH: process.env.PATH,
            HOME: dir,
            TMPDIR: workspace,
            NODE_ENV: "test",
            CACHE_DRIVER: "memory",
            BUCKET_FILES: "synthetic-mcp-pilot",
            CLOUD_PROVIDER: "gcp",
            MCP_CODEX_BIN: process.env.MCP_CODEX_BIN,
            MCP_NGINX_BIN: process.env.MCP_NGINX_BIN,
          },
          stdin: "pipe",
          stdout: "pipe",
          stderr: "ignore",
          // The test owns this process group, so failures can't leave a
          // disposable mongod, Nginx or Codex behind.
          detached: true,
        }
      )
      const reader = child.stdout.getReader()
      const decoder = new TextDecoder()
      let output = ""
      async function waitForPrompt(prompt: string) {
        const deadline = AbortSignal.timeout(20_000)
        const timeout = new Promise<never>((_, reject) => {
          deadline.addEventListener("abort", () => reject(new Error("Pilot prompt timed out")), { once: true })
        })
        while (!output.includes(prompt)) {
          const result = await Promise.race([reader.read(), timeout])
          if (result.done) throw new Error("Pilot exited before prompt")
          // Never log synthetic credentials, signed queries or callback codes.
          output += decoder.decode(result.value, { stream: true })
        }
      }
      try {
        await waitForPrompt("Pulsa Enter cuando tu navegador confíe en la CA:")
        if (callbackPrompt) {
          child.stdin.write("\n")
          await child.stdin.flush()
          await waitForPrompt("Pega la URL final de callback")
        }
        expect((await readdir(workspace)).length).toBeGreaterThan(0)
        child.kill(signal)
        expect(
          await Promise.race([child.exited, Bun.sleep(5_000).then(() => null)])
        ).toBe(0)
        expect(await readdir(workspace)).toEqual([])
        // The child reaps its actual subprocesses before returning.
        expect(() => process.kill(-child.pid, 0)).toThrow()
      } finally {
        // Only this test's detached process group, never another service.
        try {
          process.kill(-child.pid, "SIGKILL")
        } catch {}
        await child.exited
        await reader.cancel()
        await rm(dir, { recursive: true, force: true })
      }
    },
    45_000
  )
})
