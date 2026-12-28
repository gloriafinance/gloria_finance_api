import { describe, expect, it, spyOn } from "bun:test"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { execFileSync } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { MongoClient, type CommandStartedEvent } from "mongodb"
import {
  MongoClientFactory,
  MongoRepository,
} from "@abejarano/ts-mongodb-criteria"
import {
  Client,
  StreamableHTTPClientTransport,
  type FetchLike,
} from "@modelcontextprotocol/client"
import puppeteer, { type Browser } from "puppeteer"
import { Church } from "@/Church/domain/Church"
import { ChurchStatus } from "@/Church/domain/enums/ChurchStatus.enum"
import { User } from "@/SecuritySystem/domain/User"
import { UserAssignment } from "@/SecuritySystem/domain/UserAssignment"
import { Permission } from "@/SecuritySystem/domain/Permission"
import { McpGrant } from "@/SecuritySystem/domain/McpGrant"
import { McpAuthorizationAttempt } from "@/SecuritySystem/domain/McpAuthorizationAttempt"
import { PasswordAdapter } from "@/SecuritySystem/infrastructure/adapters/Password.adapter"
import { McpSecurity } from "@/SecuritySystem/infrastructure/oauth/McpSecurity"
import { UserMongoRepository } from "@/SecuritySystem/infrastructure/persistence/UserMongoRepository"
import { McpGrantMongoRepository } from "@/SecuritySystem/infrastructure/persistence/McpGrantMongoRepository"
import { McpAuthorizationError } from "@/SecuritySystem/domain/exceptions/McpAuthorizationError"
import {
  McpHttpBoundary,
  type McpHttpBoundaryConfig,
} from "@/SecuritySystem/infrastructure/mcp/McpHttpBoundary"
import {
  createGloriaMcpReadCatalog,
  MCP_READ_OAUTH_SCOPES,
} from "@/SecuritySystem/infrastructure/mcp/GloriaMcpReadCatalog"
import { MCP_READ_TOOL_POLICIES } from "@/SecuritySystem/infrastructure/mcp/McpReadToolPolicy"

const testUri = process.env.MONGO_TEST_URI
const suite = testUri ? describe : describe.skip
const browserEnabled = process.env.MCP_BROWSER_TEST === "1"
const email = "synthetic-interaction@example.invalid"
const password = "synthetic-interaction-password"
const userId = "synthetic-interaction-user"
const churchId = "synthetic-interaction-church"
const otherChurch = "synthetic-interaction-other-church"
const clientName = 'Synthetic <script>alert("never")</script> & host'
const churchName = 'Synthetic <img src=x onerror="alert(1)"> & church'
const contextScope = MCP_READ_TOOL_POLICIES.churchContext.scope
const requested = [
  contextScope,
  MCP_READ_TOOL_POLICIES.agenda.scope,
  "offline_access",
]
const pagePaths = { login: "/mcp-login", consent: "/mcp-consent" }

async function fixture() {
  const temp = await mkdtemp(join(tmpdir(), "gloria-mcp-pages-"))
  const previousUri = process.env.MONGO_URI
  const uri = new URL(testUri!)
  uri.pathname =
    "/gloria_mcp_pages_test_" + randomUUID().replaceAll("-", "").slice(0, 16)
  for (const [key, value] of Object.entries({
    readPreference: "primary",
    readConcernLevel: "majority",
    w: "majority",
    journal: "true",
    wtimeoutMS: "5000",
    timeoutMS: "10000",
    monitorCommands: "true",
  }))
    uri.searchParams.set(key, value)
  process.env.MONGO_URI = uri.href
  const control = await new MongoClient(uri.href).connect()
  const erp = control.db()
  const auth = control.db(erp.databaseName + "_mcp_oauth")
  let book: McpSecurity | undefined, boundary: McpHttpBoundary | undefined
  let server: ReturnType<typeof Bun.serve> | undefined,
    callback: ReturnType<typeof Bun.serve> | undefined
  const monitored = new Set<MongoClient>()
  async function close() {
    await boundary?.close()
    await book?.close()
    await server?.stop(true)
    await callback?.stop(true)
    await auth.dropDatabase()
    await erp.dropDatabase()
    await control.close()
    await MongoClientFactory.closeClient()
    if (previousUri === undefined) delete process.env.MONGO_URI
    else process.env.MONGO_URI = previousUri
    await rm(temp, { recursive: true, force: true })
  }
  try {
    const key = join(temp, "key.pem"),
      cert = join(temp, "cert.pem")
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=gloria-mcp-synthetic-local",
        "-addext",
        "subjectAltName=IP:127.0.0.1,DNS:host.localhost",
        "-keyout",
        key,
        "-out",
        cert,
      ],
      { stdio: "ignore" }
    )
    const tls = { key: Bun.file(key), cert: Bun.file(cert) }
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      tls,
      fetch: (request, native) =>
        boundary!.fetch(
          request,
          native,
          async () => new Response("fallback", { status: 404 })
        ),
    })
    callback = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      tls,
      fetch() {
        return new Response(
          "<!doctype html><title>Synthetic callback</title><p>Callback received</p>",
          {
            headers: {
              "Content-Type": "text/html",
              "Cache-Control": "no-store",
              "Referrer-Policy": "no-referrer",
            },
          }
        )
      },
    })
    const origin = "https://127.0.0.1:" + server.port
    // SDK 1.7.32 web clients require a non-loopback hostname for HTTPS
    // callbacks. The reserved .localhost suffix resolves only to loopback;
    // the browser maps it explicitly to 127.0.0.1 without external DNS.
    const callbackOrigin = "https://host.localhost:" + callback.port
    const redirectUri = callbackOrigin + "/callback"
    const oauth = {
      mongoUri: uri.href,
      issuer: origin + "/oauth",
      resource: origin + "/mcp",
      loginPage: origin + pagePaths.login,
      consentPage: origin + pagePaths.consent,
      scopes: [...MCP_READ_OAUTH_SCOPES],
      secret: randomBytes(32).toString("hex"),
      operatorUserIds: [userId],
    }
    const hash = await new PasswordAdapter().encrypt(password)
    await erp.collection(User.collectionName()).insertMany([
      User.fromPrimitives({
        userId,
        email,
        password: hash,
        name: "Synthetic",
        churchId,
        isActive: true,
        isSuperUser: false,
        createdAt: new Date(),
      }).toPrimitives(),
      User.fromPrimitives({
        userId: "other-user",
        email: "other@example.invalid",
        password: hash,
        name: "Other",
        churchId: otherChurch,
        isActive: true,
        isSuperUser: false,
        createdAt: new Date(),
      }).toPrimitives(),
    ])
    await erp.collection(Church.collectionName()).insertMany([
      Church.fromPrimitives({
        churchId,
        name: churchName,
        lang: "es-VE",
        timezone: "America/Caracas",
        status: ChurchStatus.ACTIVE,
      }).toPrimitives(),
      Church.fromPrimitives({
        churchId: otherChurch,
        name: "Other private church",
        status: ChurchStatus.ACTIVE,
      }).toPrimitives(),
    ])
    await erp.collection(Permission.collectionName()).insertOne(
      Permission.create({
        permissionId: "church:search",
        module: "church",
        action: "search",
        description: "Synthetic",
        isSystem: true,
      }).toPrimitives()
    )
    await erp
      .collection(UserAssignment.collectionName())
      .insertOne(
        UserAssignment.create(churchId, userId, [
          "synthetic-role",
        ]).toPrimitives()
      )
    await erp.collection("role_permissions").insertOne({
      churchId,
      roleId: "synthetic-role",
      permissionId: "church:search",
    })

    // Test-only command observation on real clients, never exposed via
    // product API. Attach to the actual pools constructed by composition.
    const connect = MongoClient.prototype.connect
    const spy = spyOn(MongoClient.prototype, "connect").mockImplementation(
      async function (this: MongoClient) {
        const client = await connect.call(this)
        monitored.add(client)
        return client
      }
    )
    let registrar: Headers,
      host: { clientId: string },
      config: McpHttpBoundaryConfig
    try {
      book = await McpSecurity.open(oauth)
      registrar = cookies(await book.login({ email, password }))
      host = await book.preregister(registrar, {
        kind: "host",
        name: clientName,
        redirectUris: [redirectUri],
        applicationType: "web",
        authMethod: "none",
        scopes: requested,
      })
      const verifier = await book.preregister(registrar, {
        kind: "resource-verifier",
        name: "Synthetic verifier",
        redirectUri: callbackOrigin + "/verify",
      })
      if (!("clientSecret" in verifier))
        throw new Error("Missing fixture verifier")
      config = {
        oauth,
        verifier: {
          clientId: verifier.clientId,
          clientSecret: verifier.clientSecret,
        },
        connectionsPage: origin + "/connections",
        browserOrigins: [],
      }
      boundary = await McpHttpBoundary.open(
        config,
        createGloriaMcpReadCatalog()
      )
    } finally {
      spy.mockRestore()
    }
    monitored.add(await MongoClientFactory.createClient())
    // TLS exception is strictly for the synthetic certificate/loopback
    // fixture, never for external URLs or production.
    const localFetch: FetchLike = async (input, init) => {
      const target = new URL(input)
      if (target.origin !== origin) throw new Error("Unexpected fixture origin")
      return fetch(target, {
        ...init,
        redirect: "manual",
        tls: { rejectUnauthorized: false },
      })
    }
    function begin() {
      const verifier = randomBytes(32).toString("base64url"),
        state = randomUUID()
      const url = new URL(oauth.issuer + "/oauth2/authorize")
      url.search = new URLSearchParams({
        response_type: "code",
        client_id: host.clientId,
        redirect_uri: redirectUri,
        resource: oauth.resource,
        scope: requested.join(" "),
        state,
        code_challenge: createHash("sha256")
          .update(verifier)
          .digest("base64url"),
        code_challenge_method: "S256",
      }).toString()
      return { url, verifier, state }
    }
    function post(
      path: string,
      body: Record<string, unknown>,
      cookie?: Headers,
      requestOrigin = origin
    ) {
      const headers = new Headers(cookie)
      headers.set("Origin", requestOrigin)
      headers.set("Accept", "application/json")
      headers.set("Content-Type", "application/json")
      return localFetch(oauth.issuer + path, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      })
    }
    function get(url: URL, cookie?: Headers, lang = "es") {
      const headers = new Headers(cookie)
      headers.set("Accept-Language", lang)
      headers.set("Accept", "text/html")
      return localFetch(url, { headers })
    }
    async function readOnlyPreview(
      work: () => Promise<void>,
      expectReads = true
    ) {
      const seen: { name: string; db: string; writes: boolean }[] = []
      const record = (event: CommandStartedEvent) =>
        seen.push({
          name: event.commandName,
          db: event.databaseName,
          writes:
            event.commandName === "aggregate" &&
            Array.isArray(event.command.pipeline) &&
            event.command.pipeline.some(
              (stage) => "$out" in stage || "$merge" in stage
            ),
        })
      for (const client of monitored) client.on("commandStarted", record)
      try {
        await work()
        const allowed = new Set([
          "find",
          "aggregate",
          "getMore",
          "killCursors",
          "count",
          "distinct",
          "listIndexes",
          "ping",
          "hello",
          "endSessions",
        ])
        expect(
          seen.filter((command) => !allowed.has(command.name) || command.writes)
        ).toEqual([])
        if (expectReads) {
          expect(
            seen.some(
              (command) =>
                command.db === erp.databaseName &&
                ["find", "aggregate"].includes(command.name)
            )
          ).toBe(true)
          expect(
            seen.some(
              (command) =>
                command.db === auth.databaseName &&
                ["find", "aggregate"].includes(command.name)
            )
          ).toBe(true)
        }
        console.log("Preview Mongo command count", seen.length)
      } finally {
        for (const client of monitored) client.off("commandStarted", record)
      }
    }
    async function restartBoundary() {
      // Simulate a cold process' Criteria 2.3.0 index registry, while
      // retaining the actual persisted BOUND attempt and Mongo replica set.
      // This test-only reset is never part of the runtime composition.
      await boundary!.close()
      const registry = Reflect.get(
        MongoRepository,
        "indexRegistry"
      ) as Set<string>
      if (!(registry instanceof Set))
        throw new Error("Unexpected Criteria registry")
      const required = [
        User.collectionName(),
        Church.collectionName(),
        McpGrant.collectionName(),
        McpAuthorizationAttempt.collectionName(),
      ]
      for (const name of required) registry.delete(name)
      const failure = spyOn(
        UserMongoRepository.getInstance(),
        "initializeIndexes"
      ).mockImplementation(async () => {
        throw new Error("Synthetic index failure")
      })
      try {
        await expect(
          McpHttpBoundary.open(config, createGloriaMcpReadCatalog())
        ).rejects.toThrow("Synthetic index failure")
      } finally {
        failure.mockRestore()
      }
      const erpClient = await MongoClientFactory.createClient()
      const provisioned = new Set<string>()
      const record = (event: CommandStartedEvent) => {
        if (
          event.commandName === "createIndexes" &&
          event.databaseName === erp.databaseName
        )
          provisioned.add(event.command.createIndexes)
      }
      erpClient.on("commandStarted", record)
      const connection = spyOn(
        MongoClient.prototype,
        "connect"
      ).mockImplementation(async function (this: MongoClient) {
        const client = await connect.call(this)
        monitored.add(client)
        return client
      })
      try {
        boundary = await McpHttpBoundary.open(
          config,
          createGloriaMcpReadCatalog()
        )
        expect(required.every((name) => provisioned.has(name))).toBe(true)
        expect(required.every((name) => registry.has(name))).toBe(true)
        console.log(
          "Cold startup provisioned ERP collections",
          provisioned.size
        )
      } finally {
        connection.mockRestore()
        erpClient.off("commandStarted", record)
      }
    }
    return {
      restartBoundary,
      origin,
      callbackOrigin,
      redirectUri,
      oauth,
      erp,
      auth,
      book,
      registrar,
      host,
      config,
      begin,
      post,
      get,
      localFetch,
      readOnlyPreview,
      close,
    }
  } catch (error) {
    await close()
    throw error
  }
}

function cookies(response: Response) {
  return new Headers({
    cookie: response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; "),
  })
}
async function target(response: Response): Promise<URL> {
  if (response.status === 302) return new URL(response.headers.get("location")!)
  expect(response.status).toBe(200)
  const body = (await response.json()) as { redirect: boolean; url: string }
  expect(body.redirect).toBe(true)
  return new URL(body.url)
}
function securePage(response: Response, html: string) {
  expect(response.status).toBe(200)
  expect(response.headers.get("content-type")).toContain("text/html")
  expect(response.headers.get("cache-control")).toBe("no-store")
  expect(response.headers.get("referrer-policy")).toBe("no-referrer")
  expect(response.headers.get("x-frame-options")).toBe("DENY")
  expect(response.headers.getSetCookie()).toEqual([])
  const csp = response.headers.get("content-security-policy")!
  const nonce = html.match(/<script nonce="([^"]+)">/)?.[1]
  expect(nonce).toBeTruthy()
  expect(csp).toContain("default-src 'none'")
  expect(csp).toContain("script-src 'nonce-" + nonce + "'")
  expect(csp).toContain("style-src 'nonce-" + nonce + "'")
  expect(csp).toContain("frame-ancestors 'none'")
  expect(csp).toContain("connect-src 'self'")
  expect(csp).not.toContain("unsafe-inline")
  expect(html).not.toContain("<script>alert")
  expect(html).not.toContain("<img src=x")
  expect(html).not.toContain("synthetic-interaction-password")
  expect(html).not.toContain(userId)
  expect(html).not.toContain(churchId)
}

suite("Real same-origin OAuth interaction pages", () => {
  it("validates signed/live previews and exact session, identity, grant and explicit consent without preview DB writes", async () => {
    const f = await fixture()
    try {
      const flow = f.begin()
      const initial = await f.localFetch(flow.url, {
        headers: { accept: "text/html" },
      })
      const loginUrl = await target(initial)
      expect(loginUrl.pathname).toBe(pagePaths.login)
      const attemptId = loginUrl.searchParams.get("gloria_attempt")!
      const attempts = f.erp.collection(
        McpAuthorizationAttempt.collectionName()
      )
      const grants = f.erp.collection(McpGrant.collectionName())
      const attemptFilter = { attemptId }
      await f.readOnlyPreview(async () => {
        const login = await f.get(loginUrl)
        const html = await login.text()
        securePage(login, html)
        expect(html).toContain('lang="es"')
        expect(html).toContain("Ingresa a tu cuenta")
        expect(html).toContain(
          "&lt;script&gt;alert(&quot;never&quot;)&lt;/script&gt; &amp; host"
        )
        expect(html).not.toContain(attemptId)
        for (const [key, value] of [
          ["scope", "mcp:cashflow:read"],
          ["gloria_attempt", randomUUID()],
          ["extra", "x"],
        ]) {
          const bad = new URL(loginUrl)
          bad.searchParams.set(key, value)
          const response = await f.get(bad)
          expect(response.status).toBe(400)
          expect(await response.text()).not.toContain('id="interaction"')
        }
        const duplicate = new URL(loginUrl)
        duplicate.searchParams.append("exp", loginUrl.searchParams.get("exp")!)
        expect((await f.get(duplicate)).status).toBe(400)
        expect(
          (await f.get(new URL(f.oauth.consentPage + loginUrl.search))).status
        ).toBe(401)
      })
      expect((await attempts.findOne(attemptFilter))?.status).toBe("STARTED")
      expect(await grants.countDocuments()).toBe(0)
      const originally = (await attempts.findOne(attemptFilter))!
      await attempts.updateOne(attemptFilter, {
        $set: { expiresAt: new Date(Date.now() - 1) },
      })
      await f.readOnlyPreview(async () =>
        expect((await f.get(loginUrl)).status).toBe(400)
      )
      expect((await attempts.findOne(attemptFilter))?.status).toBe("STARTED")
      await attempts.updateOne(attemptFilter, {
        $set: { expiresAt: originally.expiresAt },
      })
      const query = loginUrl.search.slice(1)
      expect(
        (
          await f.post("/gloria/login", {
            email: " " + email,
            password,
            oauth_query: query,
          })
        ).status
      ).toBe(400)
      expect(
        (
          await f.post("/gloria/login", {
            email,
            password,
            oauth_query: query,
            extra: true,
          })
        ).status
      ).toBe(400)
      expect(
        (
          await f.post(
            "/gloria/login",
            { email, password, oauth_query: query },
            undefined,
            "https://untrusted.example"
          )
        ).status
      ).toBe(403)
      expect((await attempts.findOne(attemptFilter))?.status).toBe("STARTED")
      const logged = await f.post("/gloria/login", {
        email,
        password,
        oauth_query: query,
      })
      const cookie = cookies(logged)
      const consentUrl = await target(logged)
      expect(consentUrl.pathname).toBe(pagePaths.consent)
      const consentQuery = consentUrl.search.slice(1)
      const bound = (await attempts.findOne(attemptFilter))!
      expect(bound.status).toBe("BOUND")
      const grantFilter = { grantId: bound.binding.grantId }
      const grant = (await grants.findOne(grantFilter))!
      expect(grant.status).toBe("PENDING")
      expect(grant.scopes).toEqual(requested)
      const sessionFilter = { _id: bound.binding.sessionId }
      const oldSession = (await f.auth
        .collection("session")
        .findOne(sessionFilter))!
      expect(oldSession).not.toBeNull()
      const another = cookies(await f.book!.login({ email, password }))
      const foreign = cookies(
        await f.book!.login({ email: "other@example.invalid", password })
      )
      const tamperedCookie = new Headers({
        cookie: cookie.get("cookie")!.replace(/=[^;]+/, "=tampered"),
      })
      await f.restartBoundary()
      await f.readOnlyPreview(async () => {
        for (const lang of ["pt-BR", "es", "en-US"]) {
          const consent = await f.get(consentUrl, cookie, lang)
          const html = await consent.text()
          securePage(consent, html)
          expect(html).toContain(
            "Synthetic &lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; church"
          )
          expect(html).toContain(
            'lang="' + (lang === "en-US" ? "en" : lang) + '"'
          )
          expect(html.match(/type="checkbox"/g)).toHaveLength(3)
          expect(html).not.toMatch(/<input[^>]+checked/)
          expect(html).toContain(
            'id="primary" type="submit" class="primary" disabled'
          )
          expect(html).not.toContain(bound.binding.sessionId)
          expect(html).not.toContain(bound.binding.grantId)
        }
        for (const badCookie of [undefined, another, foreign, tamperedCookie])
          expect((await f.get(consentUrl, badCookie)).status).toBe(401)
        expect((await f.get(loginUrl, cookie)).status).toBe(400)
        expect(
          (await f.get(new URL(f.oauth.consentPage + loginUrl.search), cookie))
            .status
        ).toBe(401)
        expect(
          (
            await f.get(
              new URL(f.oauth.issuer + "/gloria/session-preview"),
              cookie
            )
          ).status
        ).toBe(404)
      })
      expect(
        (await f.auth.collection("session").findOne(sessionFilter))?.expiresAt
      ).toEqual(oldSession.expiresAt)
      expect((await attempts.findOne(attemptFilter))?.status).toBe("BOUND")
      expect((await grants.findOne(grantFilter))?.status).toBe("PENDING")
      // An expired session remains present; preview must not invoke SDK
      // getSession's expired-session cleanup or refresh a near-expired row.
      for (const expired of [false, true]) {
        const expiresAt = new Date(Date.now() + (expired ? -1000 : 60_000))
        await f.auth
          .collection("session")
          .updateOne(sessionFilter, { $set: { expiresAt } })
        await f.readOnlyPreview(
          async () =>
            expect((await f.get(consentUrl, cookie)).status).toBe(
              expired ? 401 : 200
            ),
          !expired
        )
        expect(
          (await f.auth.collection("session").findOne(sessionFilter))?.expiresAt
        ).toEqual(expiresAt)
      }
      await f.auth
        .collection("session")
        .updateOne(sessionFilter, { $set: { expiresAt: oldSession.expiresAt } })
      await f.erp
        .collection(User.collectionName())
        .updateOne({ userId }, { $set: { churchId: otherChurch } })
      await f.readOnlyPreview(async () =>
        expect((await f.get(consentUrl, cookie)).status).toBe(400)
      )
      await f.erp
        .collection(User.collectionName())
        .updateOne({ userId }, { $set: { churchId } })
      for (const body of [
        { accept: true, oauth_query: consentQuery },
        { accept: false, oauth_query: consentQuery },
        { accept: true, scope: "", oauth_query: consentQuery },
        { accept: true, scope: "offline_access", oauth_query: consentQuery },
        { accept: true, scope: " " + contextScope, oauth_query: consentQuery },
        { accept: true, scope: "mcp:cashflow:read", oauth_query: consentQuery },
        {
          accept: true,
          scope: contextScope + " " + contextScope,
          oauth_query: consentQuery,
        },
        { accept: false, scope: contextScope, oauth_query: consentQuery },
        {
          accept: true,
          scope: contextScope,
          oauth_query: consentQuery,
          extra: true,
        },
      ]) {
        expect((await f.post("/oauth2/consent", body, cookie)).status).toBe(400)
        expect((await attempts.findOne(attemptFilter))?.status).toBe("BOUND")
        expect((await grants.findOne(grantFilter))?.status).toBe("PENDING")
      }
      expect(
        (
          await f.post(
            "/oauth2/consent",
            { accept: true, scope: contextScope, oauth_query: consentQuery },
            cookie,
            "https://evil.example"
          )
        ).status
      ).toBe(403)
      expect((await attempts.findOne(attemptFilter))?.status).toBe("BOUND")
      const denied = await target(
        await f.post(
          "/oauth2/consent",
          {
            accept: false,
            scope: requested.join(" "),
            oauth_query: consentQuery,
          },
          cookie
        )
      )
      expect(denied.searchParams.get("error")).toBe("access_denied")
      expect(denied.searchParams.get("code")).toBeNull()
      expect(denied.searchParams.get("state")).toBe(flow.state)
      expect((await grants.findOne(grantFilter))?.status).toBe("REVOKED")
      expect((await attempts.findOne(attemptFilter))?.status).toBe("CANCELLED")
      await f.readOnlyPreview(async () =>
        expect((await f.get(consentUrl, cookie)).status).toBe(400)
      )
      // A post-bind verification failure is sanitized by the SDK. Neither
      // the successful cancel nor a failed cancel can deliver a URL.
      for (const cancelFails of [false, true]) {
        const newFlow = f.begin()
        const newLogin = await target(
          await f.localFetch(newFlow.url, {
            headers: { accept: "text/html" },
          })
        )
        const rejectRead = async () => {
          throw new McpAuthorizationError("MCP_INVALID_GRANT")
        }
        const read = spyOn(
          McpGrantMongoRepository.getInstance(),
          "one"
        ).mockImplementationOnce(rejectRead)
        if (cancelFails) read.mockImplementationOnce(rejectRead)
        try {
          const response = await f.post("/gloria/login", {
            email,
            password,
            oauth_query: newLogin.search.slice(1),
          })
          expect(response.status).toBe(400)
          expect(response.headers.get("location")).toBeNull()
          expect(await response.json()).toEqual({ error: "invalid_request" })
        } finally {
          read.mockRestore()
        }
        const failed = await attempts.findOne({
          attemptId: newLogin.searchParams.get("gloria_attempt"),
        })
        expect(failed?.status).toBe(cancelFails ? "BOUND" : "CANCELLED")
        expect(
          (await grants.findOne({ grantId: failed?.binding.grantId }))?.status
        ).toBe(cancelFails ? "PENDING" : "REVOKED")
      }
    } finally {
      await f.close()
    }
  }, 45000)

  const browserIt = browserEnabled ? it : it.skip
  browserIt(
    "runs actual Chromium HTTPS login, explicit consent and denial callbacks, then SDK tools under narrowed grant",
    async () => {
      const f = await fixture()
      let browser: Browser | undefined
      try {
        browser = await puppeteer.launch({
          headless: "shell",
          pipe: true,
          acceptInsecureCerts: true,
          args: [
            "--no-sandbox",
            "--disable-setuid-sandbox",
            "--disable-background-networking",
            "--disable-dev-shm-usage",
            "--no-first-run",
            "--no-proxy-server",
            "--proxy-bypass-list=*",
            "--host-resolver-rules=MAP host.localhost 127.0.0.1",
          ],
        })
        const page = await browser.newPage()
        await page.setExtraHTTPHeaders({ "Accept-Language": "es" })
        await page.setRequestInterception(true)
        const consentPosts: {
          accept: boolean
          scope: string
          origin?: string
        }[] = []
        const callbackRequests: {
          navigation: boolean
          cookie: boolean
          resourceType: string
        }[] = []
        page.on("requestfailed", (request) => {
          const failed = new URL(request.url())
          console.log(
            "Synthetic browser request failure",
            failed.origin,
            failed.pathname,
            request.failure()?.errorText
          )
        })
        page.on("request", (request) => {
          const url = new URL(request.url())
          if (url.origin !== f.origin && url.origin !== f.callbackOrigin) {
            void request.abort()
            return
          }
          if (
            url.pathname === "/oauth/oauth2/consent" &&
            request.method() === "POST"
          ) {
            const body = JSON.parse(request.postData()!) as {
              accept: boolean
              scope: string
            }
            consentPosts.push({
              accept: body.accept,
              scope: body.scope,
              origin: request.headers().origin,
            })
          }
          if (url.origin === f.callbackOrigin && url.pathname === "/callback")
            callbackRequests.push({
              navigation: request.isNavigationRequest(),
              cookie: Boolean(request.headers().cookie),
              resourceType: request.resourceType(),
            })
          void request.continue()
        })
        const flow = f.begin()
        await page.goto(flow.url.href, { waitUntil: "domcontentloaded" })
        expect(new URL(page.url()).pathname).toBe(pagePaths.login)
        expect(await page.$eval("dd", (node) => node.textContent)).toBe(
          clientName
        )
        expect(await page.$eval("html", (node) => node.lang)).toBe("es")
        await page.type("#email", email)
        await page.type("#password", "wrong-synthetic-password")
        await page.click("#primary")
        await page.waitForFunction(() =>
          document
            .getElementById("message")
            ?.textContent?.includes("no válidos")
        )
        expect(
          await page.$eval(
            "#password",
            (node) => (node as HTMLInputElement).value
          )
        ).toBe("")
        await page.type("#password", password)
        await Promise.all([
          page.waitForNavigation({ waitUntil: "domcontentloaded" }),
          page.click("#primary"),
        ])
        expect(new URL(page.url()).pathname).toBe(pagePaths.consent)
        expect(
          await page.$$eval("dd", (nodes) =>
            nodes.map((node) => node.textContent)
          )
        ).toEqual([clientName, churchName])
        expect(
          await page.$$eval('input[name="scope"]', (boxes) =>
            boxes.map((box) => (box as HTMLInputElement).checked)
          )
        ).toEqual([false, false, false])
        expect(
          await page.$eval(
            "#primary",
            (node) => (node as HTMLButtonElement).disabled
          )
        ).toBe(true)
        await page.click('input[name="scope"][value="' + contextScope + '"]')
        expect(
          await page.$eval(
            "#primary",
            (node) => (node as HTMLButtonElement).disabled
          )
        ).toBe(false)
        await Promise.all([
          page.waitForNavigation({ waitUntil: "domcontentloaded" }),
          page.click("#primary"),
        ])
        const approved = new URL(page.url())
        expect(approved.origin + approved.pathname).toBe(f.redirectUri)
        expect(approved.searchParams.get("state")).toBe(flow.state)
        expect(approved.searchParams.get("iss")).toBe(f.oauth.issuer)
        const code = approved.searchParams.get("code")
        expect(code).toBeTruthy()
        expect(consentPosts).toEqual([
          { accept: true, scope: contextScope, origin: f.origin },
        ])
        const exchange = await f.localFetch(f.oauth.issuer + "/oauth2/token", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "authorization_code",
            client_id: f.host.clientId,
            code: code!,
            redirect_uri: f.redirectUri,
            code_verifier: flow.verifier,
            resource: f.oauth.resource,
          }),
        })
        expect(exchange.status).toBe(200)
        const tokens = (await exchange.json()) as {
          access_token: string
          scope: string
          refresh_token?: string
        }
        expect(tokens.scope).toBe(contextScope)
        expect(tokens.refresh_token).toBeUndefined()
        for (const version of ["2025-11-25", "2026-07-28"]) {
          const sdk = new Client(
            { name: "synthetic-browser-sdk", version: "1.0.0" },
            {
              supportedProtocolVersions: [version],
              versionNegotiation:
                version === "2026-07-28"
                  ? { mode: "pin", version }
                  : { mode: "legacy" },
            }
          )
          try {
            await sdk.connect(
              new StreamableHTTPClientTransport(new URL(f.oauth.resource), {
                fetch: f.localFetch,
                authProvider: { token: async () => tokens.access_token },
              })
            )
            expect(
              (await sdk.listTools()).tools.map((tool) => tool.name)
            ).toEqual(["get_church_context"])
            expect(
              (
                await sdk.callTool({
                  name: "get_church_context",
                  arguments: {},
                })
              ).structuredContent
            ).toEqual({
              name: churchName,
              effectiveLanguage: "es-VE",
              effectiveTimezone: "America/Caracas",
            })
          } finally {
            await sdk.close()
          }
        }
        const grant = await f.erp
          .collection(McpGrant.collectionName())
          .findOne({ userId, clientId: f.host.clientId, status: "ACTIVE" })
        expect(grant?.scopes).toEqual([contextScope])
        await f.book!.disconnect(f.registrar, grant!.grantId)
        const second = f.begin()
        await page.goto(second.url.href, { waitUntil: "domcontentloaded" })
        // Existing live session can go directly to a new consent page.
        if (new URL(page.url()).pathname === pagePaths.login) {
          await page.type("#email", email)
          await page.type("#password", password)
          await Promise.all([
            page.waitForNavigation({ waitUntil: "domcontentloaded" }),
            page.click("#primary"),
          ])
        }
        expect(new URL(page.url()).pathname).toBe(pagePaths.consent)
        expect(
          await page.$eval(
            "#primary",
            (node) => (node as HTMLButtonElement).disabled
          )
        ).toBe(true)
        await Promise.all([
          page.waitForNavigation({ waitUntil: "domcontentloaded" }),
          page.click("#deny"),
        ])
        const denied = new URL(page.url())
        expect(denied.origin + denied.pathname).toBe(f.redirectUri)
        expect(denied.searchParams.get("state")).toBe(second.state)
        expect(denied.searchParams.get("error")).toBe("access_denied")
        expect(denied.searchParams.get("code")).toBeNull()
        expect(consentPosts).toEqual([
          { accept: true, scope: contextScope, origin: f.origin },
          { accept: false, scope: requested.join(" "), origin: f.origin },
        ])
        expect(callbackRequests).toEqual([
          { navigation: true, cookie: false, resourceType: "document" },
          { navigation: true, cookie: false, resourceType: "document" },
        ])
        expect(
          await f.erp
            .collection(McpGrant.collectionName())
            .countDocuments({ userId, status: "ACTIVE" })
        ).toBe(0)
        expect(
          await f.erp
            .collection(McpGrant.collectionName())
            .countDocuments({ userId, status: "REVOKED" })
        ).toBe(2)
      } finally {
        try {
          await browser?.close()
        } finally {
          await f.close()
        }
      }
    },
    60000
  )
})
