// Standalone, disposable pilot. Never import from application bootstrap.
import { randomBytes } from "node:crypto"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline/promises"
import { MongoClient, type Db } from "mongodb"
import { MongoClientFactory } from "@abejarano/ts-mongodb-criteria"
import { McpTlsEdge, freeLoopbackPort } from "./McpTlsEdge"
import { localCodex, codexRpc, hostLines, waitHost } from "./McpCodexHost"

const churchId = "pilot-church"
const userId = "pilot-user"
const email = "pastor@example.invalid"
const password = randomBytes(12).toString("base64url")
const accountId = "pilot-cash"
const conceptId = "pilot-income"

async function seed(
  db: Db,
  permissions: string[],
  hash: string
): Promise<void> {
  const now = new Date()
  await db.collection("churches").insertOne({
    churchId,
    name: "Iglesia Demostración",
    status: "ACTIVE",
    lang: "es-VE",
    timezone: "America/Caracas",
    createdAt: now,
  })
  await db.collection("bk_users").insertOne({
    userId,
    churchId,
    name: "Pastor Demo",
    email,
    password: hash,
    isActive: true,
    isSuperUser: false,
    createdAt: now,
  })
  await db.collection("user_assignments").insertOne({
    churchId,
    userId,
    roles: ["pilot-role"],
    updatedAt: now,
  })
  await db.collection("permissions").insertMany(
    permissions.map((permissionId) => {
      const [module, action] = permissionId.split(":")
      return {
        permissionId,
        module,
        action,
        description: "Pilot",
        isSystem: true,
      }
    })
  )
  await db.collection("role_permissions").insertMany(
    permissions.map((permissionId) => ({
      churchId,
      roleId: "pilot-role",
      permissionId,
    }))
  )
  await db.collection("availability_accounts").insertOne({
    churchId,
    availabilityAccountId: accountId,
    accountName: "Caja demo",
    accountType: "CASH",
    symbol: "R$",
    balance: 0,
    active: true,
    createdAt: now,
    lastUpdate: null,
  })
  await db.collection("financial_concepts").insertOne({
    churchId,
    financialConceptId: conceptId,
    name: "Ofrenda demo",
    type: "INCOME",
    active: true,
    createdAt: now,
    statementCategory: "REVENUE",
    affectsResult: true,
    affectsCashFlow: true,
    affectsBalance: false,
    isOperational: true,
  })
  await db.collection("financial_months").insertOne({
    churchId,
    year: now.getUTCFullYear(),
    month: now.getUTCMonth() + 1,
    financialMonthId: `${now.getUTCFullYear()}-${now.getUTCMonth() + 1}:${churchId}`,
    closed: false,
  })
  await db.collection("schedule_events").insertOne({
    churchId,
    scheduleId: "pilot-event",
    title: "Culto de demostración",
    type: "SUNDAY_SERVICE",
    startsAt: new Date(now.getTime() + 3_600_000),
    endsAt: new Date(now.getTime() + 7_200_000),
    timezone: "America/Caracas",
    location: { name: "Salón demo" },
    director: { memberId: "pilot-director", name: "Director demo" },
    teams: [],
    createdByUserId: userId,
    visibility: "PUBLIC",
    status: "PUBLISHED",
    createdAt: now,
  })
}

async function main(): Promise<void> {
  if (
    process.env.MONGO_URI ||
    process.env.MONGO_TEST_URI ||
    process.env.NODE_ENV !== "test" ||
    process.env.CACHE_DRIVER !== "memory" ||
    process.env.BUCKET_FILES !== "synthetic-mcp-pilot" ||
    process.env.CLOUD_PROVIDER !== "gcp"
  )
    throw new Error("Usa el comando aislado de mcp-interactive-pilot.md")
  const mongo = Bun.which("mongod")
  if (!mongo || !process.env.MCP_CODEX_BIN)
    throw new Error("Se requiere mongod y MCP_CODEX_BIN")
  const dir = await mkdtemp(join(tmpdir(), "gloria-mcp-pilot-"))
  const input = createInterface({
    input: process.stdin,
    output: process.stdout,
  })
  let edge: McpTlsEdge | undefined
  let boundary:
    | Awaited<
        ReturnType<
          typeof import("@/SecuritySystem/infrastructure/mcp/McpHttpBoundary").McpHttpBoundary.open
        >
      >
    | undefined
  let book:
    | Awaited<
        ReturnType<
          typeof import("@/SecuritySystem/infrastructure/oauth/McpSecurity").McpSecurity.open
        >
      >
    | undefined
  let server: ReturnType<typeof Bun.serve> | undefined
  let daemon: ReturnType<typeof Bun.spawn> | undefined
  let host: Awaited<ReturnType<typeof localCodex>> | undefined
  let login:
    ReturnType<Awaited<ReturnType<typeof localCodex>>["spawn"]> | undefined
  const stopping = new AbortController()
  const interrupt = () => {
    stopping.abort()
    login?.kill()
  }
  input.on("SIGINT", interrupt)
  process.on("SIGINT", interrupt)
  process.on("SIGTERM", interrupt)
  try {
    const port = await freeLoopbackPort()
    const replSet = "pilot_" + randomBytes(6).toString("hex")
    const endpoint = "127.0.0.1:" + port
    daemon = Bun.spawn(
      [
        mongo,
        "--dbpath",
        dir,
        "--bind_ip",
        "127.0.0.1",
        "--port",
        String(port),
        "--replSet",
        replSet,
        "--nounixsocket",
        "--setParameter",
        "diagnosticDataCollectionEnabled=false",
        "--wiredTigerCacheSizeGB",
        "0.25",
        "--logpath",
        join(dir, "mongod.log"),
      ],
      { stdout: "ignore", stderr: "ignore" }
    )
    const log = Bun.file(join(dir, "mongod.log"))
    for (let i = 0; i < 200; i++) {
      if (daemon.exitCode !== null) throw new Error("mongod piloto terminó")
      if (
        (await log.exists()) &&
        (await log.text()).includes("Waiting for connections")
      )
        break
      if (i === 199) throw new Error("mongod piloto no inició")
      await Bun.sleep(100)
    }
    const direct = await new MongoClient(
      "mongodb://" +
        endpoint +
        "/admin?directConnection=true&serverSelectionTimeoutMS=5000"
    ).connect()
    try {
      await direct.db("admin").command({
        replSetInitiate: {
          _id: replSet,
          members: [{ _id: 0, host: endpoint }],
        },
      })
    } finally {
      await direct.close()
    }
    const uri =
      "mongodb://" +
      endpoint +
      "/gloria_synthetic_pilot?replicaSet=" +
      replSet +
      "&readPreference=primary&readConcernLevel=majority&w=majority&journal=true&wtimeoutMS=5000&timeoutMS=10000&serverSelectionTimeoutMS=15000"
    process.env.MONGO_URI = uri
    // Imported queue definitions parse config, but no queue/worker starts here.
    process.env.REDIS_HOST = "127.0.0.1"
    process.env.REDIS_PORT = "1"
    const { McpHttpBoundary } =
      await import("@/SecuritySystem/infrastructure/mcp/McpHttpBoundary")
    const { McpSecurity } =
      await import("@/SecuritySystem/infrastructure/oauth/McpSecurity")
    const { createGloriaMcpReadCatalog, MCP_READ_OAUTH_SCOPES } =
      await import("@/SecuritySystem/infrastructure/mcp/GloriaMcpReadCatalog")
    const { MCP_READ_TOOL_POLICIES } =
      await import("@/SecuritySystem/infrastructure/mcp/McpReadToolPolicy")
    const { MCP_INCOME_TOOL_POLICY } =
      await import("@/SecuritySystem/infrastructure/mcp/McpIncomeToolPolicy")
    const { PasswordAdapter } =
      await import("@/SecuritySystem/infrastructure/adapters/Password.adapter")
    const permissions = [
      ...new Set(
        [
          ...Object.values(MCP_READ_TOOL_POLICIES),
          MCP_INCOME_TOOL_POLICY,
        ].flatMap((p) => [...p.permissionsAnyOf])
      ),
    ]
    const control = await new MongoClient(uri).connect()
    try {
      await seed(
        control.db(),
        permissions,
        await new PasswordAdapter().encrypt(password)
      )
    } finally {
      await control.close()
    }
    edge = await McpTlsEdge.prepare("/login", "/consent", undefined, true)
    const origin = edge.origin
    const caPath = join(dir, "pilot-ca.pem")
    await writeFile(caPath, edge.ca, { mode: 0o600 })
    const scopes = [...MCP_READ_OAUTH_SCOPES, MCP_INCOME_TOOL_POLICY.scope]
    const oauth = {
      mongoUri: uri,
      issuer: origin + "/oauth",
      resource: origin + "/mcp",
      loginPage: origin + "/login",
      consentPage: origin + "/consent",
      scopes,
      secret: randomBytes(32).toString("hex"),
      operatorUserIds: [userId],
    }
    book = await McpSecurity.open(oauth)
    const authenticated = await book.login({ email, password })
    const registrar = new Headers({
      Cookie: authenticated.headers
        .getSetCookie()
        .map((value) => value.split(";")[0])
        .join("; "),
    })
    const callbackPort = await freeLoopbackPort()
    const callbackUri = "http://127.0.0.1:" + callbackPort + "/callback"
    const client = await book.preregister(registrar, {
      kind: "host",
      name: "Codex piloto local",
      redirectUris: [callbackUri],
      applicationType: "native",
      authMethod: "none",
      scopes,
    })
    const verifier = await book.preregister(registrar, {
      kind: "resource-verifier",
      name: "Verificador piloto",
      redirectUri: "https://host.localhost:" + callbackPort + "/verify",
    })
    if (!("clientSecret" in verifier))
      throw new Error("No se registró verificador")
    boundary = await McpHttpBoundary.open(
      {
        oauth,
        verifier: {
          clientId: verifier.clientId,
          clientSecret: verifier.clientSecret,
        },
        connectionsPage: origin + "/connections",
        incomeConfirmationPage: origin + "/income-confirmation",
        browserOrigins: [],
      },
      createGloriaMcpReadCatalog()
    )
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request, native) =>
        boundary!.fetch(
          request,
          native,
          async () => new Response(null, { status: 404 })
        ),
    })
    await edge.start(server.port)
    host = await localCodex(
      oauth.resource,
      client.clientId,
      callbackPort,
      edge.ca
    )
    console.log(
      "\nPILOTO SINTÉTICO · no producción\nCA temporal: " +
        caPath +
        "\nInstala esa CA SOLO para el navegador de prueba (ver runbook). El CLI ya confía en ella." +
        "\nUsuario: " +
        email +
        "\nContraseña efímera: " +
        password
    )
    await input.question("Pulsa Enter cuando tu navegador confíe en la CA: ", {
      signal: stopping.signal,
    })
    login = host.spawn([
      "mcp",
      "login",
      "--no-browser",
      "--scopes",
      scopes.join(","),
      "gloria",
    ])
    let authorizationUrl: string | undefined
    const capture = (line: string) => {
      const candidate = line.match(/https:\/\/[^\s]+/)?.[0]
      if (!candidate) return
      try {
        const url = new URL(candidate)
        if (url.origin === origin && url.pathname === "/oauth/oauth2/authorize")
          authorizationUrl = url.href
      } catch {
        /* diagnostics are not authorization URLs */
      }
    }
    const out = hostLines(login.stdout, capture),
      err = hostLines(login.stderr, capture)
    try {
      const url = await waitHost(
        () => authorizationUrl,
        "Codex no presentó URL de autorización"
      )
      console.log(
        "\nAbre esta URL, inicia sesión y selecciona los scopes deseados:\n" +
          url
      )
      const callback = await input.question(
        "Pega la URL final de callback (aunque el navegador muestre conexión rechazada): ",
        { signal: stopping.signal }
      )
      const target = new URL(callback)
      if (target.origin + target.pathname !== callbackUri)
        throw new Error("Callback no corresponde al cliente piloto")
      login.stdin.write(callback + "\n")
      await login.stdin.flush()
      if ((await login.exited) !== 0)
        throw new Error("Codex OAuth no completado")
    } finally {
      if (login.exitCode === null) login.kill()
      await login.exited
      await Promise.all([out, err])
    }
    login = undefined
    host.checkNetwork()
    console.log("OAuth completado. Conexiones: " + origin + "/connections")
    await codexRpc(host, async (rpc) => {
      const inventory = await rpc("mcpServerStatus/list", {
        serverName: "gloria",
      })
      const service = (
        inventory.result as {
          data?: { tools: Record<string, unknown>; authStatus: string }[]
        }
      )?.data?.[0]
      if (inventory.error || service?.authStatus !== "oAuth")
        throw new Error("Codex no autenticado")
      console.log("Tools consentidas: " + Object.keys(service.tools).join(", "))
      const started = await rpc("thread/start", {
        cwd: host!.directory,
        environments: [],
        ephemeral: true,
        approvalPolicy: "never",
        sandbox: "read-only",
      })
      const thread = (started.result as { thread?: { id: string } })?.thread
      if (!thread) throw new Error("Codex no inició hilo MCP")
      const now = new Date(),
        date = now.toISOString().slice(0, 10)
      const args: Record<string, object> = {
        get_church_context: {},
        get_account_balances: {},
        get_financial_summary: {
          year: now.getUTCFullYear(),
          month: now.getUTCMonth() + 1,
        },
        list_financial_records: {
          startDate: date,
          endDate: date,
          page: 1,
          perPage: 20,
        },
        list_upcoming_events: {
          to: new Date(now.getTime() + 24 * 3600000).toISOString(),
          page: 1,
          perPage: 20,
        },
        get_cash_flow: {
          symbol: "R$",
          startDate: date,
          endDate: date,
          groupBy: "day",
        },
        list_income_options: {},
        prepare_income: {
          availabilityAccountId: accountId,
          financialConceptId: conceptId,
          symbol: "R$",
          amount: 25.5,
          date,
          description: "Ofrenda sintética",
        },
      }
      console.log(
        "\nComandos: list | read (seis consultas) | options | prepare | status | call <tool> <JSON> | quit"
      )
      let operationId: string | undefined
      async function call(name: string, parameters: object): Promise<void> {
        const reply = await rpc("mcpServer/tool/call", {
          threadId: thread!.id,
          server: "gloria",
          tool: name,
          arguments: parameters,
        })
        host!.checkNetwork()
        if (reply.error) {
          console.log("RPC error:", reply.error.code)
          return
        }
        const result = reply.result as {
          isError?: boolean
          structuredContent?: Record<string, unknown>
          content?: unknown
        }
        console.log(
          name +
            ": " +
            JSON.stringify(result.structuredContent ?? result.content, null, 2)
        )
        if (
          name === "prepare_income" &&
          !result.isError &&
          typeof result.structuredContent?.operationId === "string"
        )
          operationId = result.structuredContent.operationId
      }
      for (;;) {
        const line = (
          await input.question("gloria> ", { signal: stopping.signal })
        ).trim()
        if (line === "quit") break
        if (line === "list") console.log(Object.keys(service.tools).join(", "))
        else if (line === "read")
          for (const name of Object.keys(args).slice(0, 6))
            await call(name, args[name]!)
        else if (line === "options") await call("list_income_options", {})
        else if (line === "prepare")
          await call("prepare_income", args.prepare_income!)
        else if (line === "status" && operationId)
          await call("get_income_operation_status", { operationId })
        else if (line.startsWith("call ")) {
          const match = /^call (\w+) (.+)$/.exec(line)
          if (!match) {
            console.log("Uso: call <tool> <JSON>")
            continue
          }
          let parsed: object
          try {
            parsed = JSON.parse(match[2]!)
          } catch {
            console.log("JSON inválido")
            continue
          }
          await call(match[1]!, parsed)
        } else
          console.log("Comando no reconocido o falta preparar una operación")
      }
    })
  } catch (error) {
    if (!(
      stopping.signal.aborted &&
      error instanceof Error &&
      error.name === "AbortError"
    ))
      throw error
  } finally {
    input.off("SIGINT", interrupt)
    input.close()
    process.off("SIGINT", interrupt)
    process.off("SIGTERM", interrupt)
    try {
      await host?.close()
      await edge?.close()
      await server?.stop(true)
      await boundary?.close()
      await book?.close()
      await MongoClientFactory.closeClient()
    } finally {
      if (daemon?.exitCode === null) {
        daemon.kill("SIGTERM")
        await daemon.exited
      }
      await rm(dir, { recursive: true, force: true })
    }
  }
}

await main().catch((error) => {
  console.error(
    "Piloto detenido:",
    error instanceof Error ? error.message : "error"
  )
  process.exitCode = 1
})
