import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  spyOn,
} from "bun:test"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { MongoClientFactory } from "@abejarano/ts-mongodb-criteria"
import { MongoClient, type Db, type CommandStartedEvent } from "mongodb"
import {
  Client,
  StreamableHTTPClientTransport,
  discoverOAuthProtectedResourceMetadata,
  discoverAuthorizationServerMetadata,
  type FetchLike,
} from "@modelcontextprotocol/client"
import {
  PROTOCOL_VERSION_META_KEY,
  CLIENT_CAPABILITIES_META_KEY,
} from "@modelcontextprotocol/server"
import { z } from "zod"
import { ChurchBankingWebhookBunAdapter } from "@/Webhook/infrastructure/http/ChurchBankingWebhookBun.adapter"
import { Church } from "@/Church/domain/Church"
import { ChurchStatus } from "@/Church/domain/enums/ChurchStatus.enum"
import { FindChurchById } from "@/Church/applications/church/FindChurchById"
import { ChurchMongoRepository } from "@/Church/infrastructure/persistence/ChurchMongoRepository"
import { createChurchContextTool } from "@/SecuritySystem/infrastructure/mcp/ChurchContextTool"
import {
  MCP_READ_SCOPES,
  MCP_READ_TOOL_POLICIES,
} from "@/SecuritySystem/infrastructure/mcp/McpReadToolPolicy"
import { User } from "@/SecuritySystem/domain/User"
import { Permission } from "@/SecuritySystem/domain/Permission"
import { UserAssignment } from "@/SecuritySystem/domain/UserAssignment"
import { McpGrant } from "@/SecuritySystem/domain/McpGrant"
import { McpAuthorizationAttempt } from "@/SecuritySystem/domain/McpAuthorizationAttempt"
import { PasswordAdapter } from "@/SecuritySystem/infrastructure/adapters/Password.adapter"
import { McpSecurity } from "@/SecuritySystem/infrastructure/oauth/McpSecurity"
import {
  McpHttpBoundary,
  mcpHttpAudit,
  type McpHttpBoundaryConfig,
} from "@/SecuritySystem/infrastructure/mcp/McpHttpBoundary"
import { McpToolRegistration } from "@/SecuritySystem/infrastructure/mcp/McpToolRegistry"
import { RolePermissionMongoRepository } from "@/SecuritySystem/infrastructure/persistence/RolePermissionMongoRepository"
import { UserMongoRepository } from "@/SecuritySystem/infrastructure/persistence/UserMongoRepository"
import { CacheProviderService } from "@/Shared/infrastructure/services/CacheProvider.service"

const testUri = process.env.MONGO_TEST_URI
const suite = testUri ? describe : describe.skip
const publicOrigin = "https://gloria.example.test",
  issuer = publicOrigin + "/oauth",
  resource = publicOrigin + "/mcp"
const browserOrigin = "https://host.example.test",
  redirectUri = browserOrigin + "/callback"
const userId = "urn:user:synthetic-boundary",
  churchId = "church-synthetic-boundary",
  email = "boundary@example.test",
  password = "synthetic-boundary-password"
const roleId = "role-synthetic-boundary",
  permissionId = "permission-synthetic-boundary",
  toolName = "get_synthetic_context",
  otherTool = "get_synthetic_other",
  secondTool = "get_synthetic_second",
  forbiddenTool = "get_synthetic_forbidden"
const scopes = [
  "context:read",
  "other:read",
  ...MCP_READ_SCOPES,
  "offline_access",
]
const contextTool = "get_church_context"
const syntheticBalances = "get_synthetic_balance_policy"
const syntheticAgenda = "get_synthetic_agenda_policy"
const requirement = {
  scope: "context:read",
  permissionsAnyOf: ["synthetic:read"] as const,
}
const modern = "2026-07-28",
  legacy = "2025-11-25"

suite("secure MCP HTTP boundary with real Bun adapter and Mongo OAuth", () => {
  let control: MongoClient,
    erp: Db,
    auth: Db,
    uri: string,
    hash: string,
    config: McpHttpBoundaryConfig,
    findChurch: FindChurchById
  let boundary: McpHttpBoundary | undefined,
    adapterServer: { close(): void } | undefined,
    local: URL,
    book: McpSecurity | undefined
  let clientId: string,
    registrar: Headers,
    executions = 0,
    hold: Promise<void> | undefined,
    release: () => void = () => {},
    abortObserved = false
  const previousUri = process.env.MONGO_URI
  beforeAll(async () => {
    const u = new URL(testUri!)
    u.pathname =
      "/gloria_mcp_boundary_test_" +
      randomUUID().replaceAll("-", "").slice(0, 12)
    for (const [key, value] of Object.entries({
      readPreference: "primary",
      readConcernLevel: "majority",
      w: "majority",
      journal: "true",
      wtimeoutMS: "5000",
      timeoutMS: "10000",
      monitorCommands: "true",
    }))
      u.searchParams.set(key, value)
    uri = u.href
    process.env.MONGO_URI = uri
    control = await new MongoClient(uri).connect()
    erp = control.db()
    auth = control.db(erp.databaseName + "_mcp_oauth")
    hash = await new PasswordAdapter().encrypt(password)
  }, 15000)
  beforeEach(async () => {
    process.env.MONGO_URI = uri
    executions = 0
    hold = undefined
    abortObserved = false
    for (const name of [
      User.collectionName(),
      Church.collectionName(),
      Permission.collectionName(),
      UserAssignment.collectionName(),
      "role_permissions",
      McpGrant.collectionName(),
      McpAuthorizationAttempt.collectionName(),
    ])
      await erp.collection(name).deleteMany({})
    for (const name of [
      "oauthConsent",
      "oauthAccessToken",
      "oauthRefreshToken",
      "verification",
      "mcpRefreshUse",
      "oauthClientResource",
      "oauthClient",
      "session",
      "user",
      "account",
    ])
      await auth.collection(name).deleteMany({})
    await erp.collection(User.collectionName()).insertOne(
      User.fromPrimitives({
        userId,
        email,
        password: hash,
        name: "Synthetic",
        churchId,
        isActive: true,
        isSuperUser: true,
        createdAt: new Date(),
        isTelegramBotConnected: false,
      }).toPrimitives()
    )
    await erp.collection(Church.collectionName()).insertOne(
      Church.fromPrimitives({
        churchId,
        status: ChurchStatus.ACTIVE,
      }).toPrimitives()
    )
    await erp.collection(Permission.collectionName()).insertOne(
      Permission.create({
        permissionId,
        module: "synthetic",
        action: "read",
        description: "Synthetic",
        isSystem: false,
      }).toPrimitives()
    )
    await erp
      .collection(UserAssignment.collectionName())
      .insertOne(
        UserAssignment.create(churchId, userId, [roleId]).toPrimitives()
      )
    await erp
      .collection("role_permissions")
      .insertOne({ churchId, roleId, permissionId })
    const oauth = {
      mongoUri: uri,
      issuer,
      resource,
      loginPage: publicOrigin + "/login",
      consentPage: publicOrigin + "/consent",
      scopes,
      secret: randomBytes(32).toString("hex"),
      operatorUserIds: [userId],
    }
    book = await McpSecurity.open(oauth)
    const login = await book.login({ email, password })
    expect(login.status).toBe(200)
    registrar = new Headers({
      cookie: login.headers
        .getSetCookie()
        .map((value) => value.split(";")[0])
        .join("; "),
    })
    const host = await book.preregister(registrar, {
      kind: "host",
      name: "Synthetic host",
      redirectUris: [redirectUri],
      applicationType: "web",
      authMethod: "none",
      scopes,
    })
    clientId = host.clientId
    const verifier = await book.preregister(registrar, {
      kind: "resource-verifier",
      name: "Synthetic verifier",
      redirectUri: browserOrigin + "/verify",
    })
    if (!("clientSecret" in verifier))
      throw new Error("Missing synthetic verifier")
    config = {
      oauth,
      verifier: {
        clientId: verifier.clientId,
        clientSecret: verifier.clientSecret,
      },
      browserOrigins: [browserOrigin],
    }
    const tool = McpToolRegistration.define({
      name: toolName,
      description: "Synthetic context",
      inputSchema: z.strictObject({}),
      requirement,
      execute: async (_args, identity, context) => {
        executions++
        if (hold) {
          await context.progress(1, 2)
          await Promise.race([
            hold,
            new Promise<void>((resolve) =>
              context.signal.addEventListener(
                "abort",
                () => {
                  abortObserved = true
                  resolve()
                },
                { once: true }
              )
            ),
          ])
          context.signal.throwIfAborted()
        }
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                churchId: identity.churchId,
                synthetic: true,
              }),
            },
          ],
        }
      },
    })
    const other = McpToolRegistration.define({
      name: otherTool,
      description: "Synthetic other scope",
      inputSchema: z.strictObject({}),
      requirement: {
        scope: "other:read",
        permissionsAnyOf: ["synthetic:read"] as const,
      },
      execute: async () => {
        executions++
        return { content: [{ type: "text", text: "synthetic" }] }
      },
    })
    const second = McpToolRegistration.define({
      name: secondTool,
      description: "Synthetic second",
      inputSchema: z.strictObject({}),
      requirement,
      execute: async () => {
        executions++
        return { content: [{ type: "text", text: "synthetic second" }] }
      },
    })
    const forbidden = McpToolRegistration.define({
      name: forbiddenTool,
      description: "Synthetic forbidden",
      inputSchema: z.strictObject({}),
      requirement: {
        scope: requirement.scope,
        permissionsAnyOf: ["synthetic:write"] as const,
      },
      execute: async () => {
        executions++
        return { content: [{ type: "text", text: "must not execute" }] }
      },
    })
    findChurch = new FindChurchById(ChurchMongoRepository.getInstance())
    const actualContext = createChurchContextTool(findChurch)
    // Only context is a real business tool. These two test-only callbacks
    // exercise future policy disjunctions over real OAuth/RBAC.
    const balancePolicy = McpToolRegistration.define({
      name: syntheticBalances,
      description: "Synthetic balance policy, no data",
      inputSchema: z.strictObject({}),
      requirement: MCP_READ_TOOL_POLICIES.balances,
      execute: async () => ({ content: [{ type: "text", text: "synthetic" }] }),
    })
    const agendaPolicy = McpToolRegistration.define({
      name: syntheticAgenda,
      description: "Synthetic agenda policy, no data",
      inputSchema: z.strictObject({}),
      requirement: MCP_READ_TOOL_POLICIES.agenda,
      execute: async () => ({ content: [{ type: "text", text: "synthetic" }] }),
    })
    boundary = await McpHttpBoundary.open(config, [
      tool,
      other,
      second,
      forbidden,
      actualContext,
      balancePolicy,
      agendaPolicy,
    ])
    const adapter = new ChurchBankingWebhookBunAdapter({
      beforeFetch: (request, server, next) =>
        boundary!.fetch(request, server, next),
      websocket: { message() {} },
    })
    const app = adapter.createApp(),
      ephemeral = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => new Response(),
      })
    const port = ephemeral.port
    await ephemeral.stop(true)
    app.set?.("hostname", "127.0.0.1")
    adapter.configure(app, port)
    app.post("/mcp/other", (req, res) => res.json(req.body))
    adapterServer = adapter.listen(app, port, () => {})
    local = new URL(`http://127.0.0.1:${port}`)
  }, 15000)
  afterEach(async () => {
    release()
    await boundary?.close()
    adapterServer?.close()
    await book?.close()
    boundary = undefined
    book = undefined
    await CacheProviderService.getInstance().invalidate(
      `auth:${churchId}:${userId}:perms`
    )
    await MongoClientFactory.closeClient()
  })
  afterAll(async () => {
    await auth?.dropDatabase()
    await erp?.dropDatabase()
    await control?.close()
    if (previousUri === undefined) delete process.env.MONGO_URI
    else process.env.MONGO_URI = previousUri
  })

  // Simulates the trusted local TLS terminator using the actual Bun TCP peer.
  const edgeFetch: FetchLike = async (url, init) => {
    const target = new URL(url)
    if (target.origin !== publicOrigin)
      throw new Error("Unexpected synthetic origin")
    const headers = new Headers(init?.headers)
    headers.set("host", target.host)
    headers.set("x-forwarded-proto", "https")
    headers.set("x-request-id", "client-supplied-id")
    return fetch(new URL(target.pathname + target.search, local), {
      ...init,
      headers,
      redirect: "manual",
    })
  }
  function request(path: string, init?: RequestInit) {
    return edgeFetch(publicOrigin + path, init)
  }
  async function redirect(response: Response) {
    const location = response.headers.get("location")
    if (location) return new URL(location)
    const data = (await response.json()) as { url?: string }
    if (!data.url)
      throw new Error("Synthetic redirect missing status=" + response.status)
    return new URL(data.url)
  }
  async function json(
    path: string,
    body: object,
    cookie?: Headers,
    origin: string | null = publicOrigin
  ) {
    const headers = new Headers(cookie)
    if (origin) headers.set("origin", origin)
    headers.set("content-type", "application/json")
    headers.set("accept", "application/json")
    return request(path, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    })
  }
  async function begin(
    requestedScopes: readonly string[] = ["context:read", "offline_access"]
  ) {
    const codeVerifier = randomBytes(32).toString("base64url"),
      state = randomUUID()
    const start = new URL(issuer + "/oauth2/authorize")
    start.search = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      resource,
      scope: requestedScopes.join(" "),
      code_challenge: createHash("sha256")
        .update(codeVerifier)
        .digest("base64url"),
      code_challenge_method: "S256",
      state,
    }).toString()
    const login = await redirect(
      await edgeFetch(start, { headers: { accept: "text/html" } })
    )
    expect(login.href.startsWith(publicOrigin + "/login?")).toBe(true)
    return { login, codeVerifier, state }
  }
  async function logged(
    flow: Awaited<ReturnType<typeof begin>>,
    loginEmail = email
  ) {
    const response = await json("/oauth/gloria/login", {
      email: loginEmail,
      password,
      oauth_query: flow.login.search.slice(1),
    })
    const cookie = new Headers({
      cookie: response.headers
        .getSetCookie()
        .map((value) => value.split(";")[0])
        .join("; "),
    })
    const consent = await redirect(response)
    expect(consent.href.startsWith(publicOrigin + "/consent?")).toBe(true)
    return { cookie, query: consent.search.slice(1) }
  }
  function exchange(
    fields: Record<string, string>,
    extra?: Record<string, string>
  ) {
    return request("/oauth/oauth2/token", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        ...extra,
      },
      body: new URLSearchParams({ resource, client_id: clientId, ...fields }),
    })
  }
  async function issue(
    requestedScopes?: readonly string[],
    loginEmail = email
  ) {
    const start = await begin(requestedScopes),
      flow = await logged(start, loginEmail)
    const target = await redirect(
      await json(
        "/oauth/oauth2/consent",
        { accept: true, oauth_query: flow.query },
        flow.cookie
      )
    )
    expect(target.searchParams.get("state")).toBe(start.state)
    const code = target.searchParams.get("code")!
    const result = await exchange({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      code_verifier: start.codeVerifier,
    })
    expect(result.status).toBe(200)
    return (await result.json()) as {
      access_token: string
      refresh_token: string
    }
  }
  function mcp(
    token: string | undefined,
    method: string,
    params: Record<string, unknown> = {},
    version = modern
  ) {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": version,
      "mcp-method": method,
      ...(method === "tools/call" ? { "mcp-name": String(params.name) } : {}),
    }
    if (token !== undefined) headers.authorization = token
    return request("/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: {
          ...params,
          ...(version === modern
            ? {
                _meta: {
                  [PROTOCOL_VERSION_META_KEY]: version,
                  [CLIENT_CAPABILITIES_META_KEY]: {},
                  ...(params._meta ?? {}),
                },
              }
            : {}),
        },
      }),
    })
  }

  async function storePermissions(codes: string[]) {
    await erp.collection(Permission.collectionName()).insertMany(
      codes.map((code) => {
        const [module, action] = code.split(":")
        return Permission.create({
          permissionId: code,
          module: module!,
          action: action!,
          description: "Synthetic exact permission",
          isSystem: true,
        }).toPrimitives()
      })
    )
  }

  async function connectForToken(token: string, version: string) {
    const sdk = new Client(
      { name: "synthetic-context", version: "1.0.0" },
      {
        supportedProtocolVersions: [version],
        versionNegotiation: {
          mode: version === modern ? { pin: version } : "legacy",
        },
      }
    )
    await sdk.connect(
      new StreamableHTTPClientTransport(new URL(resource), {
        fetch: edgeFetch,
        authProvider: { token: async () => token },
      })
    )
    return sdk
  }

  const contextScope = MCP_READ_TOOL_POLICIES.churchContext.scope
  const contextPermission =
    MCP_READ_TOOL_POLICIES.churchContext.permissionsAnyOf[0]
  const churchData = {
    name: "Synthetic Church A",
    lang: "es-VE",
    timezone: "America/Caracas",
    country: "VE",
    symbolFormatMoney: "not returned",
    email: "church-private@example.invalid",
    address: "synthetic private address",
    registerNumber: "synthetic private registry",
    ministerId: "synthetic minister id",
    wabaId: "synthetic private provider",
    accessTokenSecretId: "synthetic secret reference",
    memberRegistration: {
      token: "synthetic registration token",
      createdAt: new Date(),
    },
  }

  async function grantContextPermission() {
    await storePermissions([contextPermission])
    await RolePermissionMongoRepository.getInstance().replacePermissions(
      churchId,
      roleId,
      [contextPermission]
    )
    await erp
      .collection(Church.collectionName())
      .updateOne({ churchId }, { $set: churchData })
  }

  for (const version of [legacy, modern]) {
    it(`lists/calls the real church context on ${version}, isolates two tenants and denies revoked RBAC`, async () => {
      await grantContextPermission()
      const otherChurchId = "church-context-other",
        otherUserId = "urn:user:context-other",
        otherEmail = "context-other@example.invalid"
      // Missing effective settings are intentionally the existing domain defaults;
      // the response must not assert a country or currency.
      await erp.collection(Church.collectionName()).insertOne({
        churchId: otherChurchId,
        name: "Synthetic Church B",
        status: ChurchStatus.ACTIVE,
        email: "other-private@example.invalid",
        symbolFormatMoney: "synthetic private symbol",
      })
      await erp.collection(User.collectionName()).insertOne(
        User.fromPrimitives({
          userId: otherUserId,
          email: otherEmail,
          password: hash,
          name: "Synthetic Other",
          churchId: otherChurchId,
          isActive: true,
          isSuperUser: true,
          createdAt: new Date(),
          isTelegramBotConnected: false,
        }).toPrimitives()
      )
      await erp
        .collection(UserAssignment.collectionName())
        .insertOne(
          UserAssignment.create(otherChurchId, otherUserId, [
            roleId,
          ]).toPrimitives()
        )
      await RolePermissionMongoRepository.getInstance().replacePermissions(
        otherChurchId,
        roleId,
        [contextPermission]
      )
      const tokens = await issue([contextScope, "offline_access"])
      const sdk = await connectForToken(tokens.access_token, version)
      const read = spyOn(findChurch, "execute")
      try {
        const list = await sdk.listTools()
        expect(list.tools.map((tool) => tool.name)).toEqual([contextTool])
        const tool = list.tools[0]!
        expect(tool.annotations).toMatchObject({
          readOnlyHint: true,
          destructiveHint: false,
        })
        expect(tool.inputSchema).toMatchObject({
          type: "object",
          properties: {},
          additionalProperties: false,
        })
        expect(tool.outputSchema).toMatchObject({
          type: "object",
          additionalProperties: false,
          required: ["name", "effectiveLanguage", "effectiveTimezone"],
        })
        expect(
          Object.keys(tool.outputSchema!.properties as object).sort()
        ).toEqual(["effectiveLanguage", "effectiveTimezone", "name"])
        expect(tool.outputSchema!.properties).toMatchObject({
          name: { maxLength: 150 },
          effectiveTimezone: { maxLength: 80 },
        })
        const result = await sdk.callTool({ name: contextTool, arguments: {} })
        const expected = {
          name: churchData.name,
          effectiveLanguage: churchData.lang,
          effectiveTimezone: churchData.timezone,
        }
        expect(result.isError).not.toBe(true)
        expect(result.structuredContent).toEqual(expected)
        expect(result.content).toEqual([
          { type: "text", text: JSON.stringify(expected) },
        ])
        expect(read).toHaveBeenCalledWith(churchId)
        const serialized = JSON.stringify(result)
        for (const sensitive of [
          churchId,
          userId,
          clientId,
          churchData.email,
          churchData.address,
          churchData.registerNumber,
          churchData.ministerId,
          churchData.wabaId,
          churchData.accessTokenSecretId,
          churchData.memberRegistration.token,
          churchData.symbolFormatMoney,
          "Synthetic Church B",
          tokens.access_token,
          tokens.refresh_token,
        ])
          expect(serialized).not.toContain(sensitive)
        const before = read.mock.calls.length
        for (const args of [
          { churchId: otherChurchId },
          { userId: otherUserId },
          { name: "extra" },
        ]) {
          const invalid = await sdk.callTool({
            name: contextTool,
            arguments: args,
          })
          expect(invalid.isError).toBe(true)
        }
        expect(read).toHaveBeenCalledTimes(before)

        const otherToken = await issue(
          [contextScope, "offline_access"],
          otherEmail
        )
        const otherSdk = await connectForToken(otherToken.access_token, version)
        try {
          const otherResult = await otherSdk.callTool({
            name: contextTool,
            arguments: {},
          })
          expect(otherResult.structuredContent).toEqual({
            name: "Synthetic Church B",
            effectiveLanguage: "pt-BR",
            effectiveTimezone: "America/Sao_Paulo",
          })
          expect(read).toHaveBeenCalledWith(otherChurchId)
          expect(JSON.stringify(otherResult)).not.toContain(churchData.name)
        } finally {
          await otherSdk.close()
        }

        const beforeInvalid = read.mock.calls.length
        for (const [field, value] of [
          ["name", ""],
          ["name", "x".repeat(151)],
          ["lang", "not_a_language"],
          ["timezone", "Not/A_Timezone"],
          ["timezone", "x".repeat(81)],
        ] as const) {
          await erp
            .collection(Church.collectionName())
            .updateOne({ churchId }, { $set: { [field]: value } })
          const malformed = await sdk.callTool({
            name: contextTool,
            arguments: {},
          })
          expect(malformed.isError).toBe(true)
          expect(malformed.structuredContent).toBeUndefined()
          expect(JSON.stringify(malformed.content)).toContain(
            "MCP operation unavailable"
          )
          await erp
            .collection(Church.collectionName())
            .updateOne({ churchId }, { $set: { [field]: churchData[field] } })
        }
        expect(read).toHaveBeenCalledTimes(beforeInvalid + 5)
        // Inject a deterministic change between fresh authorization and the
        // actual read: the tool must not trust a stale/mismatched aggregate.
        for (const church of [
          Church.fromPrimitives({
            churchId: otherChurchId,
            status: ChurchStatus.ACTIVE,
            name: "Unexpected foreign church",
          }),
          Church.fromPrimitives({
            churchId,
            status: ChurchStatus.DISABLED,
            name: "Unexpected inactive church",
          }),
        ]) {
          read.mockResolvedValueOnce(church)
          const deniedRead = await sdk.callTool({
            name: contextTool,
            arguments: {},
          })
          expect(deniedRead.isError).toBe(true)
          expect(deniedRead.structuredContent).toBeUndefined()
          expect(JSON.stringify(deniedRead.content)).toContain(
            "MCP authorization denied"
          )
          expect(JSON.stringify(deniedRead.content)).not.toContain(
            church.getName()
          )
        }
        await CacheProviderService.getInstance().set(
          `auth:${churchId}:${userId}:perms`,
          { roles: [roleId], permissions: [contextPermission] },
          300
        )
        await RolePermissionMongoRepository.getInstance().replacePermissions(
          churchId,
          roleId,
          []
        )
        expect((await sdk.listTools()).tools).toEqual([])
        const denied = await mcp(
          "Bearer " + tokens.access_token,
          "tools/call",
          { name: contextTool, arguments: {} },
          version
        )
        expect(denied.status).toBe(403)
        expect(
          (
            await mcp(
              "Bearer " + otherToken.access_token,
              "tools/call",
              { name: contextTool, arguments: {} },
              version
            )
          ).status
        ).toBe(200)
      } finally {
        read.mockRestore()
        await sdk.close()
      }
    }, 30000)
  }

  it("authorizes either exact balance and agenda permission with real consent, never a wildcard or missing scope", async () => {
    const balances = MCP_READ_TOOL_POLICIES.balances,
      agenda = MCP_READ_TOOL_POLICIES.agenda
    await storePermissions([
      ...balances.permissionsAnyOf,
      ...agenda.permissionsAnyOf,
      contextPermission,
      "financial_configuration:*",
      "schedule:*",
    ])
    const tokens = await issue([balances.scope, agenda.scope, "offline_access"])
    const sdk = await connectForToken(tokens.access_token, modern)
    try {
      for (const permissions of [
        [balances.permissionsAnyOf[0], agenda.permissionsAnyOf[1]],
        [balances.permissionsAnyOf[1]!, agenda.permissionsAnyOf[0]],
      ]) {
        await RolePermissionMongoRepository.getInstance().replacePermissions(
          churchId,
          roleId,
          [...permissions, contextPermission]
        )
        expect((await sdk.listTools()).tools.map((tool) => tool.name)).toEqual([
          syntheticBalances,
          syntheticAgenda,
        ])
        for (const name of [syntheticBalances, syntheticAgenda]) {
          expect(
            (await sdk.callTool({ name, arguments: {} })).isError
          ).not.toBe(true)
        }
      }
      const absentScope = await mcp(
        "Bearer " + tokens.access_token,
        "tools/call",
        { name: contextTool, arguments: {} }
      )
      expect(absentScope.status).toBe(403)
      expect(absentScope.headers.get("www-authenticate")).toContain(
        "insufficient_scope"
      )
      await RolePermissionMongoRepository.getInstance().replacePermissions(
        churchId,
        roleId,
        ["financial_configuration:*", "schedule:*", contextPermission]
      )
      expect((await sdk.listTools()).tools).toEqual([])
      for (const name of [syntheticBalances, syntheticAgenda]) {
        expect(
          (
            await mcp("Bearer " + tokens.access_token, "tools/call", {
              name,
              arguments: {},
            })
          ).status
        ).toBe(403)
      }
    } finally {
      await sdk.close()
    }
  }, 25000)

  it("discards a legitimate church read when the verified ERP Mongo singleton is replaced during execution", async () => {
    await grantContextPermission()
    const tokens = await issue([contextScope, "offline_access"])
    const actual = await MongoClientFactory.createClient()
    const execute = findChurch.execute.bind(findChurch)
    const read = spyOn(findChurch, "execute").mockImplementationOnce(
      async (id) => {
        const church = await execute(id)
        expect(church.getName()).toBe(churchData.name)
        await MongoClientFactory.closeClient()
        const replacement = await MongoClientFactory.createClient()
        expect(replacement).not.toBe(actual)
        return church
      }
    )
    const audit = spyOn(mcpHttpAudit, "tool")
    try {
      const result = await mcp("Bearer " + tokens.access_token, "tools/call", {
        name: contextTool,
        arguments: {},
      })
      expect(result.status).toBe(200)
      const payload = await result.text()
      expect(payload).toContain("MCP operation unavailable")
      expect(payload).not.toContain(churchData.name)
      expect(payload).not.toContain("structuredContent")
      expect(read).toHaveBeenCalledTimes(1)
      expect(audit.mock.calls.map(([event]) => event.outcome)).toEqual([
        "unavailable",
      ])
    } finally {
      read.mockRestore()
      audit.mockRestore()
    }
  }, 15000)

  for (const version of [legacy, modern])
    it(`discovers OAuth and invokes scoped synthetic tool using actual MCP ${version}`, async () => {
      const missing = await mcp(undefined, "tools/list", {}, version)
      expect(missing.status).toBe(401)
      const challenge = missing.headers.get("www-authenticate")!
      expect(challenge).toContain("resource_metadata=")
      expect(challenge).toContain(
        publicOrigin + "/.well-known/oauth-protected-resource/mcp"
      )
      const prm = await discoverOAuthProtectedResourceMetadata(
        resource,
        { protocolVersion: version },
        edgeFetch
      )
      expect(prm.resource).toBe(resource)
      expect(prm.authorization_servers).toEqual([issuer])
      const metadata = await discoverAuthorizationServerMetadata(issuer, {
        fetchFn: edgeFetch,
        protocolVersion: version,
      })
      expect(metadata?.issuer).toBe(issuer)
      expect(metadata?.token_endpoint).toBe(issuer + "/oauth2/token")
      expect(metadata?.introspection_endpoint).toBeUndefined()
      expect(metadata?.registration_endpoint).toBeUndefined()
      expect(metadata?.revocation_endpoint).toBeUndefined()
      const legacyMetadata = await request(
        "/.well-known/oauth-authorization-server"
      )
      expect(await legacyMetadata.json()).toMatchObject({ issuer })
      expect(
        legacyMetadata.headers.get("access-control-allow-origin")
      ).toBeNull()
      const tokens = await issue()
      const bearer = "Bearer " + tokens.access_token
      const sdk = new Client(
        { name: "synthetic", version: "1.0.0" },
        {
          supportedProtocolVersions: [version],
          versionNegotiation: {
            mode: version === modern ? { pin: version } : "legacy",
          },
        }
      )
      const actual = await MongoClientFactory.createClient()
      const events: CommandStartedEvent[] = []
      const record = (event: CommandStartedEvent) => events.push(event)
      actual.on("commandStarted", record)
      const requestAuditSpy = spyOn(mcpHttpAudit, "request")
      const toolAuditSpy = spyOn(mcpHttpAudit, "tool")
      const reads = (name: string) =>
        events.filter(
          (event) => event.commandName === "find" && event.command.find === name
        )
      const count = (name: string) => reads(name).length
      try {
        // Measure authenticated exchanges before connecting the SDK client: its
        // background legacy GET can overlap subsequent POSTs and distort counts.
        const ping = await mcp(bearer, "ping", {}, version)
        expect(ping.status).toBe(version === modern ? 404 : 200)
        await ping.text()
        const bearerGrantReads = count(McpGrant.collectionName()),
          bearerIdentityReads = count(User.collectionName())
        expect(bearerGrantReads).toBeGreaterThan(0)
        expect(bearerIdentityReads).toBeGreaterThan(0)
        expect(count(UserAssignment.collectionName())).toBe(0)
        events.length = 0
        const catalogue = await mcp(bearer, "tools/list", {}, version)
        expect(catalogue.status).toBe(200)
        const catalogueBody = await catalogue.text()
        expect(catalogueBody).toContain(toolName)
        expect(catalogueBody).toContain(secondTool)
        expect(catalogueBody).not.toContain(otherTool)
        expect(catalogueBody).not.toContain(forbiddenTool)
        expect(count(McpGrant.collectionName())).toBe(bearerGrantReads + 2)
        expect(
          reads(McpGrant.collectionName()).every(
            (event) => event.command.readConcern?.level === "linearizable"
          )
        ).toBe(true)
        expect(count(User.collectionName())).toBe(bearerIdentityReads + 1)
        expect(count(UserAssignment.collectionName())).toBe(1)
        expect(count("role_permissions")).toBe(1)
        expect(count(Permission.collectionName())).toBe(1)
        events.length = 0
        requestAuditSpy.mockClear()
        toolAuditSpy.mockClear()
        const measured = await mcp(
          bearer,
          "tools/call",
          { name: toolName, arguments: {} },
          version
        )
        expect(measured.status).toBe(200)
        expect(await measured.text()).toContain(churchId)
        expect(count(McpGrant.collectionName())).toBe(
          (bearerGrantReads + 2) * 2
        )
        expect(count(User.collectionName())).toBe((bearerIdentityReads + 1) * 2)
        expect(count(UserAssignment.collectionName())).toBe(2)
        expect(count("role_permissions")).toBe(2)
        expect(count(Permission.collectionName())).toBe(2)
        const toolAudit = toolAuditSpy.mock.calls[0]?.[0]
        const requestAudit = requestAuditSpy.mock.calls
          .map(([event]) => event)
          .find((event) => event.mcpRequestId === toolAudit?.mcpRequestId)
        const records = [
          ...toolAuditSpy.mock.calls,
          ...requestAuditSpy.mock.calls,
        ]
        expect(toolAudit).toMatchObject({
          tool: toolName,
          outcome: "success",
          mcpRequestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        })
        expect(requestAudit).toMatchObject({
          endpoint: "mcp",
          status: 200,
          mcpRequestId: toolAudit?.mcpRequestId,
        })
        expect(Object.keys(toolAudit).sort()).toEqual([
          "mcpRequestId",
          "outcome",
          "tool",
        ])
        expect(Object.keys(requestAudit).sort()).toEqual([
          "durationMs",
          "endpoint",
          "mcpRequestId",
          "status",
        ])
        const logged = JSON.stringify(records)
        for (const secret of [
          tokens.access_token,
          tokens.refresh_token,
          config.verifier.clientSecret,
          email,
          password,
          userId,
          churchId,
          clientId,
          "client-supplied-id",
        ])
          expect(logged).not.toContain(secret)
        events.length = 0
        const malformed = await request("/mcp", {
          method: "POST",
          headers: {
            authorization: bearer,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": version,
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1 }),
        })
        expect(malformed.status).toBe(400)
        await malformed.text()
        expect(count(UserAssignment.collectionName())).toBe(0)
        expect(executions).toBe(1)
        events.length = 0
        executions = 0
        await sdk.connect(
          new StreamableHTTPClientTransport(new URL(resource), {
            fetch: edgeFetch,
            authProvider: { token: async () => tokens.access_token },
          })
        )
        expect(count(UserAssignment.collectionName())).toBe(0)
        expect(count("role_permissions")).toBe(0)
        expect((await sdk.listTools()).tools.map((tool) => tool.name)).toEqual([
          toolName,
          secondTool,
        ])
        const result = await sdk.callTool({ name: toolName, arguments: {} })
        expect(result.isError).not.toBe(true)
        expect(JSON.stringify(result.content)).toContain(churchId)
        expect(executions).toBe(1)
        const invalid = await sdk.callTool({
          name: toolName,
          arguments: { churchId: "foreign" },
        })
        expect(invalid.isError).toBe(true)
        expect(executions).toBe(1)
        const insufficient = await mcp(
          bearer,
          "tools/call",
          { name: otherTool, arguments: {} },
          version
        )
        expect(insufficient.status).toBe(403)
        expect(insufficient.headers.get("www-authenticate")).toContain(
          "insufficient_scope"
        )
        const deniedAudit = toolAuditSpy.mock.calls
          .map(([event]) => event)
          .find(
            (event) => event.tool === otherTool && event.outcome === "denied"
          )
        expect(deniedAudit?.mcpRequestId).toMatch(/^[0-9a-f-]{36}$/)
        expect(
          requestAuditSpy.mock.calls
            .map(([event]) => event)
            .find((event) => event.mcpRequestId === deniedAudit?.mcpRequestId)
            ?.status
        ).toBe(403)
        expect(
          (
            await mcp(
              bearer,
              "tools/call",
              { name: forbiddenTool, arguments: {} },
              version
            )
          ).status
        ).toBe(403)
        expect(executions).toBe(1)
        const cache = CacheProviderService.getInstance()
        await cache.set(
          `auth:${churchId}:${userId}:perms`,
          { roles: [roleId], permissions: ["synthetic:read"] },
          300
        )
        await RolePermissionMongoRepository.getInstance().replacePermissions(
          churchId,
          roleId,
          []
        )
        expect((await sdk.listTools()).tools).toEqual([])
        expect(
          (
            await mcp(
              bearer,
              "tools/call",
              { name: toolName, arguments: {} },
              version
            )
          ).status
        ).toBe(403)
        expect(executions).toBe(1)
        await RolePermissionMongoRepository.getInstance().replacePermissions(
          churchId,
          roleId,
          [permissionId]
        )
        await erp.collection(Church.collectionName()).insertOne(
          Church.fromPrimitives({
            churchId: "church-synthetic-other",
            status: ChurchStatus.ACTIVE,
          }).toPrimitives()
        )
        await erp
          .collection(User.collectionName())
          .updateOne(
            { userId },
            { $set: { churchId: "church-synthetic-other" } }
          )
        expect((await mcp(bearer, "tools/list", {}, version)).status).toBe(401)
        await erp
          .collection(User.collectionName())
          .updateOne({ userId }, { $set: { churchId } })
        const stored = await auth
          .collection("oauthAccessToken")
          .findOne({ clientId })
        expect(stored?.expiresAt).toBeInstanceOf(Date)
        await auth
          .collection("oauthAccessToken")
          .updateOne(
            { _id: stored!._id },
            { $set: { expiresAt: new Date(Date.now() - 1000) } }
          )
        expect((await mcp(bearer, "tools/list", {}, version)).status).toBe(401)
        await auth
          .collection("oauthAccessToken")
          .updateOne(
            { _id: stored!._id },
            { $set: { expiresAt: stored!.expiresAt } }
          )
        const user = await UserMongoRepository.getInstance().one({ userId })
        user!.disable()
        await UserMongoRepository.getInstance().upsert(user!)
        expect((await mcp(bearer, "tools/list", {}, version)).status).toBe(401)
        user!.enable()
        await UserMongoRepository.getInstance().upsert(user!)
        const grant = await erp
          .collection(McpGrant.collectionName())
          .findOne({ clientId })
        await book!.disconnect(registrar, grant!.grantId)
        expect((await mcp(bearer, "tools/list", {}, version)).status).toBe(401)
      } finally {
        actual.off("commandStarted", record)
        requestAuditSpy.mockRestore()
        toolAuditSpy.mockRestore()
        await sdk.close()
      }
    }, 25000)

  it("applies the same catalogue authorization to legacy batch and rejects any forbidden call before effects", async () => {
    const tokens = await issue(),
      bearer = "Bearer " + tokens.access_token
    const batch = (names: string[]) =>
      request("/mcp", {
        method: "POST",
        headers: {
          authorization: bearer,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": legacy,
        },
        body: JSON.stringify(
          names.map((name, index) => ({
            jsonrpc: "2.0",
            id: index + 1,
            method: "tools/call",
            params: { name, arguments: {} },
          }))
        ),
      })
    expect((await batch([toolName, forbiddenTool])).status).toBe(403)
    expect(executions).toBe(0)
    const allowed = await batch([toolName, secondTool])
    const output = await allowed.text()
    expect(allowed.status).toBe(200)
    expect(output).toContain(churchId)
    expect(output).toContain("synthetic second")
    expect(executions).toBe(2)
  }, 15000)

  it("rejects host, spoofed proto, untrusted origin/CSRF, malformed Bearer and oversized body before effects", async () => {
    const direct = await boundary!.fetch(
      new Request("http://gloria.example.test/mcp", {
        headers: {
          host: "gloria.example.test",
          "x-forwarded-proto": "https",
          "x-forwarded-for": "127.0.0.1",
        },
      }),
      undefined,
      async () => new Response()
    )
    expect(direct.status).toBe(400)
    expect(
      (
        await fetch(new URL("/mcp", local), {
          headers: { host: "evil.example.test", "x-forwarded-proto": "https" },
        })
      ).status
    ).toBe(400)
    expect(
      (
        await fetch(new URL("/mcp", local), {
          headers: {
            host: "gloria.example.test",
            "x-forwarded-proto": "https,http",
          },
        })
      ).status
    ).toBe(400)
    expect(
      (
        await fetch(new URL("/mcp", local), {
          headers: { host: "gloria.example.test" },
        })
      ).status
    ).toBe(400)
    expect(
      (
        await fetch(new URL("/mcp", local), {
          headers: {
            host: "gloria.example.test:444",
            "x-forwarded-proto": "https",
          },
        })
      ).status
    ).toBe(400)
    // An HTTPS URL alone is not evidence of TLS without the native listener.
    expect(
      (
        await boundary!.fetch(
          new Request(resource, { headers: { host: "gloria.example.test" } }),
          undefined,
          async () => new Response()
        )
      ).status
    ).toBe(400)
    expect(
      (await request("/mcp", { headers: { origin: "null" } })).status
    ).toBe(403)
    expect(
      (
        await request("/mcp", {
          headers: { origin: "https://host.example.test:444" },
        })
      ).status
    ).toBe(403)
    const preflight = await request("/mcp", {
      method: "OPTIONS",
      headers: {
        origin: browserOrigin,
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization, content-type",
      },
    })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get("access-control-allow-origin")).toBe(
      browserOrigin
    )
    expect(preflight.headers.get("access-control-allow-credentials")).toBeNull()
    const start = await begin(),
      sessions = await auth.collection("session").countDocuments()
    expect(
      (
        await json(
          "/oauth/gloria/login",
          { email, password, oauth_query: start.login.search.slice(1) },
          undefined,
          null
        )
      ).status
    ).toBe(403)
    expect(
      (
        await json(
          "/oauth/gloria/login",
          { email, password, oauth_query: start.login.search.slice(1) },
          undefined,
          browserOrigin
        )
      ).status
    ).toBe(403)
    expect(await auth.collection("session").countDocuments()).toBe(sessions)
    const flow = await logged(start)
    const pending = await erp
      .collection(McpAuthorizationAttempt.collectionName())
      .findOne({})
    expect(pending?.status).toBe("BOUND")
    expect(
      (
        await json(
          "/oauth/oauth2/consent",
          { accept: true, oauth_query: flow.query },
          flow.cookie,
          browserOrigin
        )
      ).status
    ).toBe(403)
    expect(
      (
        await erp
          .collection(McpAuthorizationAttempt.collectionName())
          .findOne({})
      )?.status
    ).toBe("BOUND")
    expect(
      (
        await json(
          "/oauth/oauth2/consent",
          { accept: true, oauth_query: flow.query },
          flow.cookie,
          publicOrigin
        )
      ).status
    ).toBe(200)
    expect(
      (
        await exchange(
          { grant_type: "refresh_token", refresh_token: "synthetic" },
          { cookie: "synthetic=1" }
        )
      ).status
    ).toBe(400)
    for (const header of [
      "Bearer bad trailing",
      "Bearer bad,Bearer second",
      "Bearer bad",
      "Basic bad",
    ])
      expect((await mcp(header, "tools/list")).status).toBe(401)
    expect(
      (await request("/oauth/oauth2/introspect", { method: "POST" })).status
    ).toBe(404)
    expect(
      (await request("/oauth/oauth2/register", { method: "POST" })).status
    ).toBe(404)
    const large = await request("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "x".repeat(65537),
    })
    expect(large.status).toBe(413)
    const deleteBody = await request("/mcp", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: "{}",
    })
    expect(deleteBody.status).toBe(400)
    expect(await deleteBody.json()).toEqual({ error: "invalid_request" })
    // Exercise declarations even where Fetch does not permit a GET body. Only the transport context is synthetic.
    for (const header of [
      { "content-length": "1" },
      { "transfer-encoding": "chunked" },
    ]) {
      const rejected = await boundary!.fetch(
        new Request(resource, {
          method: "GET",
          headers: { host: "gloria.example.test", ...header },
        }),
        { url: new URL(resource), requestIP: () => ({ address: "127.0.0.1" }) },
        async () => new Response()
      )
      expect(rejected.status).toBe(400)
      expect(await rejected.json()).toEqual({ error: "invalid_request" })
    }
    const fallback = await request("/mcp/other", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ safe: true }),
    })
    expect(await fallback.json()).toEqual({ safe: true })
    expect(executions).toBe(0)
  }, 20000)

  it("rate limits trusted peer independently of XFF and fails closed when ERP client is replaced", async () => {
    const tokens = await issue()
    for (let i = 0; i < 9; i++)
      expect(
        (
          await request("/oauth/gloria/login", {
            method: "POST",
            headers: {
              origin: publicOrigin,
              "content-type": "application/json",
              "x-forwarded-for": `192.0.2.${i}`,
            },
            body: "{}",
          })
        ).status
      ).toBe(400)
    const limited = await request("/oauth/gloria/login", {
      method: "POST",
      headers: {
        origin: publicOrigin,
        "content-type": "application/json",
        "x-forwarded-for": "203.0.113.99",
      },
      body: "{}",
    })
    expect(limited.status).toBe(429)
    expect(limited.headers.get("retry-after")).toBe("60")
    await MongoClientFactory.closeClient()
    await MongoClientFactory.createClient()
    expect(
      (await mcp("Bearer " + tokens.access_token, "tools/list")).status
    ).toBe(503)
  }, 15000)

  it("preserves streaming progress and aborts pending tool without buffering the response", async () => {
    const tokens = await issue()
    hold = new Promise<void>((resolve) => {
      release = resolve
    })
    const controller = new AbortController()
    const pending = request("/mcp", {
      method: "POST",
      headers: {
        authorization: "Bearer " + tokens.access_token,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": modern,
        "mcp-method": "tools/call",
        "mcp-name": toolName,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: toolName,
          arguments: {},
          _meta: {
            [PROTOCOL_VERSION_META_KEY]: modern,
            [CLIENT_CAPABILITIES_META_KEY]: {},
            progressToken: "synthetic-progress",
          },
        },
      }),
      signal: controller.signal,
    })
    const response = await pending
    expect(response.headers.get("content-type")).toContain("text/event-stream")
    const reader = response.body!.getReader()
    let text = ""
    while (!text.includes("notifications/progress")) {
      const first = await reader.read()
      if (first.done) throw new Error("Missing SSE progress")
      text += new TextDecoder().decode(first.value)
    }
    expect(text).toContain("synthetic-progress")
    expect(text).not.toContain("church-synthetic-boundary")
    expect(executions).toBe(1)
    controller.abort()
    await reader.cancel().catch(() => {})
    await Bun.sleep(100)
    release()
    expect(abortObserved).toBe(true)
  }, 15000)
})
