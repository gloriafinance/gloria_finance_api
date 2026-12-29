import { afterEach, describe, expect, it } from "bun:test"
import { randomBytes, randomUUID } from "node:crypto"
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { MongoClient } from "mongodb"
import { HealthModule } from "bun-platform-kit"
import { MongoClientFactory } from "@abejarano/ts-mongodb-criteria"
import { Church } from "@/Church/domain/Church"
import { ChurchStatus } from "@/Church/domain/enums/ChurchStatus.enum"
import { User } from "@/SecuritySystem/domain/User"
import { PasswordAdapter } from "@/SecuritySystem/infrastructure/adapters/Password.adapter"
import {
  McpRuntimeService,
  readMcpRuntimeConfig,
} from "@/SecuritySystem/infrastructure/mcp/McpRuntime"
import { MCP_READ_OAUTH_SCOPES } from "@/SecuritySystem/infrastructure/mcp/GloriaMcpReadCatalog"
import { MCP_INCOME_TOOL_POLICY } from "@/SecuritySystem/infrastructure/mcp/McpIncomeToolPolicy"
import { MongoDBService } from "@/bootstrap/MongoDB.service"
import { SocketIOService } from "@/bootstrap/ServerSocketService"
import {
  ChurchBankingWebhookBunAdapter,
  type ChurchBankingWebhookRequest,
} from "@/Webhook/infrastructure/http/ChurchBankingWebhookBun.adapter"
import { preregisterMcpClient } from "../../../scripts/mcp-preregister"

const keys = [
  "MCP_ENABLED",
  "MCP_INCOME_ENABLED",
  "MCP_EXPENSE_ENABLED",
  "MCP_PURCHASE_ENABLED",
  "MCP_AGENDA_ENABLED",
  "MCP_PUBLIC_ORIGIN",
  "MCP_OAUTH_SECRET",
  "MCP_OPERATOR_USER_IDS",
  "MCP_VERIFIER_CLIENT_ID",
  "MCP_VERIFIER_CLIENT_SECRET",
  "MCP_BROWSER_ORIGINS",
  "MCP_OAUTH_MONGO_URI",
  "MONGO_URI",
] as const
const original = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
const origin = "https://mcp.example.test"

function clear() {
  for (const key of keys) delete process.env[key]
}

function configure(uri: string) {
  process.env.MCP_ENABLED = "true"
  process.env.MCP_PUBLIC_ORIGIN = origin
  process.env.MCP_OAUTH_SECRET = randomBytes(32).toString("hex")
  process.env.MCP_OPERATOR_USER_IDS = "synthetic-operator"
  process.env.MONGO_URI = uri
}

afterEach(() => {
  clear()
  for (const key of keys) {
    if (original[key] !== undefined) process.env[key] = original[key]
  }
})

describe("MCP production environment", () => {
  it("defaults to disabled, ignores unconfigured MCP settings when off, and never opens a boundary", () => {
    clear()
    expect(readMcpRuntimeConfig()).toBeUndefined()
    process.env.MCP_ENABLED = "false"
    process.env.MCP_PUBLIC_ORIGIN = "not-a-url"
    expect(readMcpRuntimeConfig()).toBeUndefined()
    process.env.MCP_ENABLED = "TRUE"
    expect(() => readMcpRuntimeConfig()).toThrow("MCP_ENABLED")
  })

  it("fails closed on partial config and derives server-owned read/income scopes", () => {
    clear()
    configure("mongodb://127.0.0.1:1/synthetic")
    expect(() => readMcpRuntimeConfig()).toThrow("MCP_VERIFIER_CLIENT_ID")
    process.env.MCP_VERIFIER_CLIENT_ID = "synthetic-id"
    process.env.MCP_VERIFIER_CLIENT_SECRET = "synthetic-secret"
    const config = readMcpRuntimeConfig()!
    expect(config.oauth.mongoUri).toBe(process.env.MONGO_URI!)
    expect(config.oauth.resource).toBe(origin + "/mcp")
    expect(config.oauth.issuer).toBe(origin + "/oauth")
    expect(config.oauth.loginPage).toBe(origin + "/login")
    expect(config.oauth.consentPage).toBe(origin + "/consent")
    expect(config.connectionsPage).toBe(origin + "/connections")
    expect(config.oauth.scopes).toEqual([...MCP_READ_OAUTH_SCOPES])
    process.env.MCP_AGENDA_ENABLED = "true"
    expect(readMcpRuntimeConfig()!.oauth.scopes).toEqual([
      ...MCP_READ_OAUTH_SCOPES,
      "mcp:agenda:create",
    ])
    process.env.MCP_AGENDA_ENABLED = "1"
    expect(() => readMcpRuntimeConfig()).toThrow("MCP_AGENDA_ENABLED")
    process.env.MCP_AGENDA_ENABLED = "false"
    expect(readMcpRuntimeConfig()!.oauth.scopes).toEqual([
      ...MCP_READ_OAUTH_SCOPES,
    ])
    expect(config.browserOrigins).toEqual([])
    expect(config.incomeConfirmationPage).toBeUndefined()
    expect(config.purchaseConfirmationPage).toBeUndefined()
    process.env.MCP_PURCHASE_ENABLED = "true"
    expect(readMcpRuntimeConfig()!.purchaseConfirmationPage).toBe(
      origin + "/purchase-confirmation"
    )
    expect(readMcpRuntimeConfig()!.oauth.scopes).toContain(
      "mcp:purchase:prepare"
    )
    expect(readMcpRuntimeConfig()!.oauth.scopes).toContain(
      "mcp:purchase:record"
    )
    process.env.MCP_PURCHASE_ENABLED = "1"
    expect(() => readMcpRuntimeConfig()).toThrow("MCP_PURCHASE_ENABLED")
    process.env.MCP_PURCHASE_ENABLED = "false"
    expect(readMcpRuntimeConfig()!.oauth.scopes).toEqual([
      ...MCP_READ_OAUTH_SCOPES,
    ])
    expect(readMcpRuntimeConfig()!.purchaseConfirmationPage).toBeUndefined()
    process.env.MCP_INCOME_ENABLED = "true"
    expect(readMcpRuntimeConfig()!.oauth.scopes).toContain(
      MCP_INCOME_TOOL_POLICY.scope
    )
    expect(readMcpRuntimeConfig()!.oauth.scopes).toContain("mcp:income:record")
    expect(readMcpRuntimeConfig()!.oauth.scopes).toContain("mcp:income:bank")
    expect(readMcpRuntimeConfig()!.incomeConfirmationPage).toBe(
      origin + "/income-confirmation"
    )
    process.env.MCP_INCOME_ENABLED = "1"
    expect(() => readMcpRuntimeConfig()).toThrow("MCP_INCOME_ENABLED")
    process.env.MCP_INCOME_ENABLED = "false"
    expect(readMcpRuntimeConfig()!.oauth.scopes).toEqual([
      ...MCP_READ_OAUTH_SCOPES,
    ])
    expect(readMcpRuntimeConfig()!.incomeConfirmationPage).toBeUndefined()
    expect(readMcpRuntimeConfig()!.expenseConfirmationPage).toBeUndefined()
    process.env.MCP_EXPENSE_ENABLED = "true"
    expect(readMcpRuntimeConfig()!.oauth.scopes).toContain(
      "mcp:expense:prepare"
    )
    expect(readMcpRuntimeConfig()!.expenseConfirmationPage).toBe(
      origin + "/expense-confirmation"
    )
    expect(readMcpRuntimeConfig()!.oauth.scopes).toContain("mcp:expense:record")
    process.env.MCP_EXPENSE_ENABLED = "1"
    expect(() => readMcpRuntimeConfig()).toThrow("MCP_EXPENSE_ENABLED")
    process.env.MCP_EXPENSE_ENABLED = "false"
    expect(readMcpRuntimeConfig()!.oauth.scopes).toEqual([
      ...MCP_READ_OAUTH_SCOPES,
    ])
    expect(readMcpRuntimeConfig()!.expenseConfirmationPage).toBeUndefined()
    process.env.MCP_BROWSER_ORIGINS = "https://browser.example.test/"
    expect(() => readMcpRuntimeConfig()).toThrow("MCP_BROWSER_ORIGINS")
    delete process.env.MCP_BROWSER_ORIGINS
    process.env.MCP_PUBLIC_ORIGIN = "http://mcp.example.test"
    expect(() => readMcpRuntimeConfig()).toThrow("MCP_PUBLIC_ORIGIN")
  })

  it("refuses partial enabled config in the real app entrypoint before Mongo or listener startup", async () => {
    clear()
    configure("mongodb://127.0.0.1:1/synthetic?serverSelectionTimeoutMS=500")
    const child = Bun.spawn({
      cmd: [process.execPath, "--no-env-file", "src/app.ts"],
      env: {
        ...process.env,
        NODE_ENV: "test",
        APP_PORT: "0",
        CACHE_DRIVER: "memory",
        BUCKET_FILES: "synthetic-mcp-runtime",
        CLOUD_PROVIDER: "gcp",
      },
      stdout: "pipe",
      stderr: "pipe",
    })
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    expect(code).not.toBe(0)
    expect(stderr).toContain("MCP_VERIFIER_CLIENT_ID")
    expect(stdout).not.toContain("Server running")
    expect(stderr).not.toContain("MongoServerSelectionError")
  }, 10000)
})

const testUri = process.env.MONGO_TEST_URI
const mongoSuite = testUri ? describe : describe.skip
mongoSuite("MCP runtime with real local Mongo replica set and adapter", () => {
  it("preregisters privately, composes REST/webhook/Socket.IO fallback over TCP, and closes before Mongo", async () => {
    clear()
    const uri = new URL(testUri!)
    // Never allow this test to target an external Mongo deployment.
    expect(uri.hostname).toBe("127.0.0.1")
    uri.pathname =
      "/gloria_mcp_runtime_test_" +
      randomUUID().replaceAll("-", "").slice(0, 12)
    for (const [key, value] of Object.entries({
      readPreference: "primary",
      readConcernLevel: "majority",
      w: "majority",
      journal: "true",
      wtimeoutMS: "5000",
      timeoutMS: "10000",
    }))
      uri.searchParams.set(key, value)
    configure(uri.href)
    const control = await new MongoClient(uri.href).connect()
    const db = control.db()
    const dir = await mkdtemp(join(tmpdir(), "gloria-mcp-runtime-"))
    const email = "synthetic@example.test"
    const password = "synthetic-private-password"
    const mongo = new MongoDBService()
    let runtime: McpRuntimeService | undefined
    let server: ReturnType<ChurchBankingWebhookBunAdapter["listen"]> | undefined
    try {
      await db.collection(Church.collectionName()).insertOne(
        Church.fromPrimitives({
          churchId: "synthetic-church",
          status: ChurchStatus.ACTIVE,
        }).toPrimitives()
      )
      await db.collection(User.collectionName()).insertOne(
        User.fromPrimitives({
          userId: "synthetic-operator",
          email,
          name: "Synthetic",
          password: await new PasswordAdapter().encrypt(password),
          churchId: "synthetic-church",
          isActive: true,
          isSuperUser: true,
          createdAt: new Date(),
          isTelegramBotConnected: false,
        }).toPrimitives()
      )
      const requestFile = join(dir, "request.json")
      const resultFile = join(dir, "verifier.json")
      await writeFile(
        requestFile,
        JSON.stringify({
          kind: "resource-verifier",
          name: "Synthetic verifier",
          redirectUri: origin + "/verify",
        })
      )
      await preregisterMcpClient(requestFile, resultFile, { email, password })
      expect((await stat(resultFile)).mode & 0o777).toBe(0o600)
      const verifier = JSON.parse(await readFile(resultFile, "utf8"))
      expect(verifier.kind).toBe("resource-verifier")
      expect(verifier.clientSecret).toBeTruthy()
      await expect(
        preregisterMcpClient(requestFile, resultFile, { email, password })
      ).rejects.toThrow()
      // A valid ERP login not in the operator allowlist cannot preregister.
      const unauthorizedFile = join(dir, "unauthorized.json")
      process.env.MCP_OPERATOR_USER_IDS = "different-operator"
      await expect(
        preregisterMcpClient(requestFile, unauthorizedFile, { email, password })
      ).rejects.toThrow()
      expect(await readFile(unauthorizedFile, "utf8")).toBe("")
      process.env.MCP_OPERATOR_USER_IDS = "synthetic-operator"
      const invalidRequest = join(dir, "invalid.json")
      const invalidResult = join(dir, "invalid-result.json")
      await writeFile(
        invalidRequest,
        JSON.stringify({
          kind: "resource-verifier",
          name: "Invalid",
          redirectUri: origin + "/verify",
          unexpected: "not allowed",
        })
      )
      await expect(
        preregisterMcpClient(invalidRequest, invalidResult, { email, password })
      ).rejects.toThrow("Invalid MCP registration request")
      await expect(stat(invalidResult)).rejects.toThrow()
      process.env.MCP_VERIFIER_CLIENT_ID = verifier.clientId
      process.env.MCP_VERIFIER_CLIENT_SECRET = verifier.clientSecret
      const hostRequest = join(dir, "host.json")
      const hostResult = join(dir, "host-result.json")
      await writeFile(
        hostRequest,
        JSON.stringify({
          kind: "host",
          name: "Synthetic host",
          applicationType: "web",
          authMethod: "none",
          redirectUris: ["https://client.example.test/callback"],
          scopes: [...MCP_READ_OAUTH_SCOPES],
        })
      )
      await preregisterMcpClient(hostRequest, hostResult, { email, password })
      expect(
        JSON.parse(await readFile(hostResult, "utf8")).clientSecret
      ).toBeUndefined()
      expect((await stat(hostResult)).mode & 0o777).toBe(0o600)

      await mongo.initialize()
      const shared = await MongoClientFactory.createClient()
      const socketOptions =
        SocketIOService.getInstance().getBunWebSocketAdapterOptions()
      runtime = await McpRuntimeService.open(
        readMcpRuntimeConfig()!,
        socketOptions
      )
      const options = runtime.getAdapterOptions()
      expect(options.websocket).toBe(socketOptions.websocket)
      const adapter = new ChurchBankingWebhookBunAdapter(options)
      const app = adapter.createApp()
      const ephemeral = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => new Response(),
      })
      const port = ephemeral.port
      ephemeral.stop(true)
      app.set?.("hostname", "127.0.0.1")
      adapter.configure(app, port)
      await new HealthModule().init(app, { runtime: adapter.runtime, adapter })
      app.post("/webhooks/church-banking", (req, res) =>
        res.json({
          payload: new TextDecoder().decode(
            (req as ChurchBankingWebhookRequest).rawBody
          ),
        })
      )
      server = adapter.listen(app, port, () => {})
      await mongo.start(server)
      await runtime.start(server)
      expect(await MongoClientFactory.createClient()).toBe(shared)
      const local = "http://127.0.0.1:" + port
      const trustedHeaders = {
        host: new URL(origin).host,
        "x-forwarded-proto": "https",
      }
      const metadata = await fetch(
        local + "/.well-known/oauth-protected-resource/mcp",
        { headers: trustedHeaders }
      )
      expect(metadata.status).toBe(200)
      expect((await metadata.json()).resource).toBe(origin + "/mcp")
      expect(
        (await fetch(local + "/mcp", { headers: trustedHeaders })).status
      ).toBe(401)
      expect((await (await fetch(local + "/health")).json()).status).toBe("ok")
      const body = '{"amount": 12}'
      const webhook = await fetch(local + "/webhooks/church-banking", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      })
      expect(await webhook.json()).toEqual({ payload: body })
      const socket = await fetch(local + "/socket.io/?EIO=4&transport=polling")
      expect(socket.status).toBe(200)
      expect(await socket.text()).toContain('"sid"')
      const websocket = new WebSocket(
        local.replace("http:", "ws:") + "/socket.io/?EIO=4&transport=websocket"
      )
      try {
        const handshake = await new Promise<string>((resolve, reject) => {
          const timeout = setTimeout(
            () => reject(new Error("Socket.IO upgrade timed out")),
            3000
          )
          websocket.addEventListener(
            "message",
            (event) => {
              clearTimeout(timeout)
              resolve(String(event.data))
            },
            { once: true }
          )
          websocket.addEventListener(
            "error",
            () => {
              clearTimeout(timeout)
              reject(new Error("Socket.IO upgrade failed"))
            },
            { once: true }
          )
        })
        expect(handshake).toContain('"sid"')
      } finally {
        websocket.close()
      }
      // Stop in the same order as BunKitServer's reverse service lifecycle.
      await runtime.stop()
      expect(
        (await fetch(local + "/mcp", { headers: trustedHeaders })).status
      ).toBe(503)
      expect(await MongoClientFactory.createClient()).toBe(shared)
      expect((await (await fetch(local + "/health")).json()).status).toBe("ok")
      await mongo.stop()
    } finally {
      await runtime?.stop()
      server?.close()
      await mongo.stop()
      await control.db(db.databaseName + "_mcp_oauth").dropDatabase()
      await db.dropDatabase()
      await control.close()
      await rm(dir, { recursive: true, force: true })
    }
  }, 30000)
})
