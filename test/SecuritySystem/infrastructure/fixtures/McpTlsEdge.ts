import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { FetchLike } from "@modelcontextprotocol/client"

export const testTlsEdge = process.env.MCP_EDGE_TLS_TEST === "1"

export async function freeLoopbackPort(): Promise<number> {
  const listener = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(),
  })
  const port = listener.port
  await listener.stop(true)
  return port
}

/** Opt-in local test fixture, not an application adapter or deployment. */
export class McpTlsEdge {
  readonly origin: string
  readonly tls: {
    key: ReturnType<typeof Bun.file>
    cert: ReturnType<typeof Bun.file>
  }
  readonly browserEnv: NodeJS.ProcessEnv
  private child: ReturnType<typeof Bun.spawn> | undefined
  private constructor(
    private readonly dir: string,
    private readonly binary: string,
    private readonly port: number,
    readonly ca: string,
    private readonly loginPath: string,
    private readonly consentPath: string,
    private readonly income: boolean,
    private readonly expense: boolean
  ) {
    this.origin = "https://127.0.0.1:" + port
    this.tls = {
      key: Bun.file(join(dir, "leaf.key")),
      cert: Bun.file(join(dir, "leaf.pem")),
    }
    this.browserEnv = {
      ...process.env,
      HOME: join(dir, "home"),
      XDG_CONFIG_HOME: join(dir, "home", ".config"),
    }
  }

  static async prepare(
    loginPath: string,
    consentPath: string,
    port?: number,
    income = false,
    expense = false
  ): Promise<McpTlsEdge> {
    // Only the two known fixture page layouts, no config path interpolation.
    if (
      !["/login", "/mcp-login"].includes(loginPath) ||
      !["/consent", "/mcp-consent"].includes(consentPath)
    )
      throw new Error("Invalid synthetic edge paths")
    const binary = process.env.MCP_NGINX_BIN ?? Bun.which("nginx")
    if (!binary)
      throw new Error("MCP_EDGE_TLS_TEST requires local Nginx (MCP_NGINX_BIN)")
    const selected = port ?? (await freeLoopbackPort())
    if (!Number.isInteger(selected) || selected < 1024 || selected > 65535)
      throw new Error("Invalid local edge port")
    const dir = await mkdtemp(join(tmpdir(), "gloria-mcp-edge-"))
    const command = (name: string, args: string[]) =>
      execFileSync(name, args, { cwd: dir, stdio: "ignore" })
    try {
      await mkdir(join(dir, "home", ".pki", "nssdb"), { recursive: true })
      command("openssl", [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=Gloria synthetic CA",
        "-addext",
        "basicConstraints=critical,CA:TRUE",
        "-addext",
        "keyUsage=critical,keyCertSign,cRLSign",
        "-keyout",
        "ca.key",
        "-out",
        "ca.pem",
      ])
      command("openssl", [
        "req",
        "-new",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-subj",
        "/CN=Gloria synthetic TLS",
        "-keyout",
        "leaf.key",
        "-out",
        "leaf.csr",
      ])
      await writeFile(
        join(dir, "leaf.ext"),
        "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1,DNS:host.localhost\n"
      )
      command("openssl", [
        "x509",
        "-req",
        "-in",
        "leaf.csr",
        "-CA",
        "ca.pem",
        "-CAkey",
        "ca.key",
        "-CAcreateserial",
        "-days",
        "1",
        "-extfile",
        "leaf.ext",
        "-out",
        "leaf.pem",
      ])
      command("openssl", ["verify", "-CAfile", "ca.pem", "leaf.pem"])
      // Chrome Linux reads local trust from an isolated NSS database/profile.
      const nss = "sql:" + join(dir, "home", ".pki", "nssdb")
      command("certutil", ["-N", "-d", nss, "--empty-password"])
      command("certutil", [
        "-A",
        "-d",
        nss,
        "-n",
        "Gloria synthetic CA",
        "-t",
        "C,,",
        "-i",
        join(dir, "ca.pem"),
      ])
      return new McpTlsEdge(
        dir,
        binary,
        selected,
        await readFile(join(dir, "ca.pem"), "utf8"),
        loginPath,
        consentPath,
        income,
        expense
      )
    } catch (error) {
      await rm(dir, { recursive: true, force: true })
      throw error
    }
  }

  async start(upstreamPort: number): Promise<void> {
    if (
      !Number.isInteger(upstreamPort) ||
      upstreamPort < 1024 ||
      upstreamPort > 65535 ||
      this.child
    )
      throw new Error("Invalid synthetic upstream port/state")
    const template = await Bun.file(
      new URL("./mcp-edge.nginx.conf", import.meta.url)
    ).text()
    const replacements = {
      "@DIR@": this.dir,
      "@HOST@": new URL(this.origin).host,
      "@EDGE_PORT@": String(this.port),
      "@UPSTREAM_PORT@": String(upstreamPort),
      "@LOGIN_PATH@": this.loginPath,
      "@CONSENT_PATH@": this.consentPath,
      "@EXPENSE_ROUTES@": this.expense
        ? "~^/expense-confirmation(?:[?]|$) expense_page;\n        ~^/expense-confirmation/confirm(?:[?]|$) expense_confirm;\n        ~^/expense-confirmation/cancel(?:[?]|$) expense_cancel;"
        : "",
      "@INCOME_ROUTES@": this.income
        ? "~^/income-confirmation(?:[?]|$) income_page;\n        ~^/income-confirmation/confirm(?:[?]|$) income_confirm;\n        ~^/income-confirmation/cancel(?:[?]|$) income_cancel;"
        : "",
    }
    const config = Object.entries(replacements).reduce(
      (text, [key, value]) => text.replaceAll(key, value),
      template
    )
    const path = join(this.dir, "nginx.conf")
    await writeFile(path, config)
    const args = ["-p", this.dir + "/", "-c", path]
    execFileSync(this.binary, ["-t", ...args], { stdio: "ignore" })
    this.child = Bun.spawn([this.binary, ...args], {
      stdout: "ignore",
      stderr: "ignore",
    })
    // The ready probe is an edge-only denied path, with TLS verification on.
    for (let i = 0; i < 40; i++) {
      if (this.child.exitCode !== null)
        throw new Error("Synthetic Nginx exited")
      try {
        const response = await this.fetch(this.origin + "/edge-startup-probe")
        if (response.status === 404) return
      } catch {}
      await Bun.sleep(50)
    }
    throw new Error("Synthetic Nginx TLS start unavailable")
  }

  readonly fetch: FetchLike = async (input, init) => {
    const target = new URL(input)
    if (target.origin !== this.origin)
      throw new Error("Unexpected synthetic edge origin")
    return fetch(target, { ...init, redirect: "manual", tls: { ca: this.ca } })
  }

  async logs(): Promise<{ access: string; error: string }> {
    return {
      access: await readFile(join(this.dir, "access.log"), "utf8"),
      error: await readFile(join(this.dir, "error.log"), "utf8"),
    }
  }

  async close(): Promise<void> {
    if (this.child && this.child.exitCode === null) {
      this.child.kill("SIGTERM")
      await this.child.exited
    }
    await rm(this.dir, { recursive: true, force: true })
  }
}
