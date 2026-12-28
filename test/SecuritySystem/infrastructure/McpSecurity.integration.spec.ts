import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { MongoClientFactory } from "@abejarano/ts-mongodb-criteria"
import { MongoClient, type CommandStartedEvent, type Db } from "mongodb"
import { Church } from "@/Church/domain/Church"
import { ChurchStatus } from "@/Church/domain/enums/ChurchStatus.enum"
import { ChurchMongoRepository } from "@/Church/infrastructure/persistence/ChurchMongoRepository"
import { CacheProviderService } from "@/Shared/infrastructure/services/CacheProvider.service"
import { User } from "@/SecuritySystem/domain/User"
import { Permission } from "@/SecuritySystem/domain/Permission"
import { UserAssignment } from "@/SecuritySystem/domain/UserAssignment"
import { McpGrant } from "@/SecuritySystem/domain/McpGrant"
import { McpAuthorizationAttempt } from "@/SecuritySystem/domain/McpAuthorizationAttempt"
import { PasswordAdapter } from "@/SecuritySystem/infrastructure/adapters/Password.adapter"
import { UserMongoRepository } from "@/SecuritySystem/infrastructure/persistence/UserMongoRepository"
import { PermissionMongoRepository } from "@/SecuritySystem/infrastructure/persistence/PermissionMongoRepository"
import { UserAssignmentMongoRepository } from "@/SecuritySystem/infrastructure/persistence/UserAssignmentMongoRepository"
import { RolePermissionMongoRepository } from "@/SecuritySystem/infrastructure/persistence/RolePermissionMongoRepository"
import {
  McpMongoPolicy,
  readMcpMongoTopology,
} from "@/SecuritySystem/infrastructure/persistence/McpMongoPolicy"
import { McpOAuthStorage } from "@/SecuritySystem/infrastructure/oauth/McpOAuthStorage"
import { McpSecurity } from "@/SecuritySystem/infrastructure/oauth/McpSecurity"
import type { McpOAuthConfig } from "@/SecuritySystem/infrastructure/oauth/McpOAuthConfig"

const testUri = process.env.MONGO_TEST_URI
const suite = testUri ? describe : describe.skip
const churchId = "church-synthetic-fresh"
const userId = "urn:user:synthetic-fresh-superuser"
const email = "fresh@example.test"
const password = "synthetic-test-password"
const roleId = "role-synthetic"
const permissionId = "permission-synthetic"
const requirement = {
  scope: "context:read",
  permissionsAnyOf: ["synthetic:read"] as const,
}
const cacheKey = `auth:${churchId}:${userId}:perms`
const redirectUri = "https://host.example.test/callback"

suite("MCP security composition on real MongoDB replica set", () => {
  let control: MongoClient
  let erp: Db
  let auth: Db
  let strictUri: string
  let config: McpOAuthConfig
  let security: McpSecurity | undefined
  let hash: string
  const previousUri = process.env.MONGO_URI

  beforeAll(async () => {
    const uri = new URL(testUri!)
    uri.pathname =
      "/gloria_mcp_security_test_" +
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
      uri.searchParams.set(key, value)
    strictUri = uri.href
    process.env.MONGO_URI = strictUri
    control = await new MongoClient(strictUri).connect()
    erp = control.db()
    auth = control.db(erp.databaseName + "_mcp_oauth")
    hash = await new PasswordAdapter().encrypt(password)
    config = {
      mongoUri: strictUri,
      issuer: "https://gloria.example.test/oauth",
      resource: "https://gloria.example.test/mcp",
      loginPage: "https://gloria.example.test/login",
      consentPage: "https://gloria.example.test/consent",
      scopes: ["context:read", "offline_access"],
      secret: randomBytes(32).toString("hex"),
      operatorUserIds: [userId],
    }
  }, 15000)

  beforeEach(async () => {
    process.env.MONGO_URI = strictUri
    await Promise.all(
      [
        User.collectionName(),
        Church.collectionName(),
        Permission.collectionName(),
        UserAssignment.collectionName(),
        "role_permissions",
        McpGrant.collectionName(),
        McpAuthorizationAttempt.collectionName(),
      ].map((name) => erp.collection(name).deleteMany({}))
    )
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
        createdAt: new Date(),
        isActive: true,
        isSuperUser: true,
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
  })
  afterEach(async () => {
    await security?.close()
    security = undefined
    await MongoClientFactory.closeClient()
    await CacheProviderService.getInstance().invalidate(cacheKey)
    process.env.MONGO_URI = strictUri
  })
  afterAll(async () => {
    await auth?.dropDatabase()
    await erp?.dropDatabase()
    await control?.close()
    if (previousUri === undefined) delete process.env.MONGO_URI
    else process.env.MONGO_URI = previousUri
  })

  it("rejects weak effective ERP settings before provider startup, even if env changes after connection", async () => {
    const before = await auth.listCollections({}, { nameOnly: true }).toArray()
    for (const [key, value] of [
      ["readPreference", "secondaryPreferred"],
      ["readConcernLevel", "local"],
      ["w", "1"],
      ["journal", "false"],
      ["wtimeoutMS", null],
      ["timeoutMS", null],
      ["timeoutMS", "20000"],
      ["directConnection", "true"],
    ] as const) {
      const weak = new URL(strictUri)
      if (value === null) weak.searchParams.delete(key)
      else weak.searchParams.set(key, value)
      process.env.MONGO_URI = weak.href
      const actual = await MongoClientFactory.createClient()
      process.env.MONGO_URI = strictUri
      await expect(McpSecurity.open(config)).rejects.toThrow(
        "MCP ERP MongoDB policy unavailable"
      )
      expect(await MongoClientFactory.createClient()).toBe(actual)
      await MongoClientFactory.closeClient()
    }
    expect(
      await auth.listCollections({}, { nameOnly: true }).toArray()
    ).toEqual(before)
  }, 20000)

  it("matches actual OAuth and ERP namespace/topology before creating indexes", async () => {
    const actual = await MongoClientFactory.createClient()
    const topology = await readMcpMongoTopology(actual)
    expect(topology.database).toBe(erp.databaseName)
    expect(topology.members.length).toBeGreaterThan(0)
    const mismatch = new URL(strictUri)
    mismatch.pathname += "_wrong"
    const otherAuth = control.db(mismatch.pathname.slice(1) + "_mcp_oauth")
    await expect(
      McpSecurity.open({ ...config, mongoUri: mismatch.href })
    ).rejects.toThrow("topology mismatch")
    expect(await otherAuth.listCollections().toArray()).toEqual([])
    await expect(
      McpOAuthStorage.open(strictUri, {
        ...topology,
        replicaSet: "different-synthetic-set",
      })
    ).rejects.toThrow("topology mismatch")
    security = await McpSecurity.open(config)
    expect((await security.metadata()).issuer).toBe(config.issuer)
  }, 15000)

  async function session(): Promise<Headers> {
    const response = await security!.login({ email, password })
    expect(response.status).toBe(200)
    return new Headers({
      cookie: response.headers
        .getSetCookie()
        .map((cookie) => cookie.split(";")[0])
        .join("; "),
    })
  }
  const host = {
    kind: "host",
    name: "Synthetic host",
    redirectUris: [redirectUri],
    applicationType: "web",
    authMethod: "none",
    scopes: ["context:read", "offline_access"],
  } as const
  async function register(cookie: Headers) {
    const client = await security!.preregister(cookie, {
      ...host,
      redirectUris: [...host.redirectUris],
      scopes: [...host.scopes],
    })
    const verifier = await security!.preregister(cookie, {
      kind: "resource-verifier",
      name: "Synthetic verifier",
      redirectUri: "https://resource.example.test/callback",
    })
    if (!("clientSecret" in verifier))
      throw new Error("Synthetic verifier missing secret")
    return { client, verifier }
  }
  async function redirect(response: Response): Promise<URL> {
    const location = response.headers.get("location")
    if (location) return new URL(location)
    const body = (await response.json()) as { url?: string }
    if (!body.url) throw new Error("Synthetic OAuth redirect missing")
    return new URL(body.url)
  }
  async function jsonRequest(
    path: string,
    body: object,
    cookie?: Headers
  ): Promise<Response> {
    const headers = new Headers(cookie)
    headers.set("origin", new URL(config.issuer).origin)
    headers.set("content-type", "application/json")
    headers.set("accept", "application/json")
    return security!.handle(
      new Request(config.issuer + path, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      })
    )
  }
  async function begin(clientId: string) {
    const verifier = randomBytes(32).toString("base64url")
    const start = new URL(config.issuer + "/oauth2/authorize")
    start.search = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      resource: config.resource,
      scope: config.scopes.join(" "),
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      state: randomUUID(),
    }).toString()
    const login = await redirect(
      await security!.handle(
        new Request(start.href, { headers: { accept: "text/html" } })
      )
    )
    const response = await jsonRequest("/gloria/login", {
      email,
      password,
      oauth_query: login.search.slice(1),
    })
    const cookie = new Headers({
      cookie: response.headers
        .getSetCookie()
        .map((value) => value.split(";")[0])
        .join("; "),
    })
    const consent = await redirect(response)
    return { verifier, cookie, consent: consent.search.slice(1) }
  }
  function consent(flow: Awaited<ReturnType<typeof begin>>) {
    return jsonRequest(
      "/oauth2/consent",
      {
        accept: true,
        scope: new URLSearchParams(flow.consent).get("scope")!,
        oauth_query: flow.consent,
      },
      flow.cookie
    )
  }
  function token(fields: Record<string, string>) {
    return security!.handle(
      new Request(config.issuer + "/oauth2/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ resource: config.resource, ...fields }),
      })
    )
  }
  async function issue(clientId: string) {
    const flow = await begin(clientId)
    const code = (await redirect(await consent(flow))).searchParams.get("code")!
    const response = await token({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      redirect_uri: redirectUri,
      code_verifier: flow.verifier,
    })
    expect(response.status).toBe(200)
    return (await response.json()) as {
      access_token: string
      refresh_token: string
    }
  }

  it("uses real primary majority reads for identity and RBAC, ignores stale cache and denies revoked permissions/identity", async () => {
    security = await McpSecurity.open(config)
    const actual = await MongoClientFactory.createClient()
    const hello = await actual.db().admin().command({ hello: 1 })
    const client = await register(await session())
    const issued = await issue(client.client.clientId)
    const verified = await security.verifyAccessToken(
      issued.access_token,
      client.verifier
    )
    expect(verified?.churchId).toBe(churchId)
    const events: CommandStartedEvent[] = []
    const record = (event: CommandStartedEvent) => events.push(event)
    actual.on("commandStarted", record)
    try {
      const cache = CacheProviderService.getInstance()
      const cached = {
        roles: [roleId],
        permissions: [requirement.permissionsAnyOf[0]],
      }
      await cache.set(cacheKey, cached, 300)
      expect(await security.authorizeTool(verified!, requirement)).toEqual({
        userId,
        churchId,
        grantId: verified!.grantId,
        clientId: verified!.clientId,
      })
      for (const name of [
        User.collectionName(),
        Church.collectionName(),
        UserAssignment.collectionName(),
        "role_permissions",
        Permission.collectionName(),
      ]) {
        const reads = events.filter(
          (event) => event.commandName === "find" && event.command.find === name
        )
        expect(reads.length).toBeGreaterThan(0)
        for (const event of reads) {
          expect(event.address).toBe(hello.primary)
          expect(event.command.readConcern?.level).toBe("majority")
          expect(event.command.$readPreference?.mode ?? "primary").toBe(
            "primary"
          )
          expect(event.command.maxTimeMS).toBeGreaterThan(0)
          expect(event.command.maxTimeMS).toBeLessThanOrEqual(10000)
        }
      }
      const grantReads = events.filter(
        (event) =>
          event.commandName === "find" &&
          event.command.find === McpGrant.collectionName()
      )
      expect(grantReads).toHaveLength(2)
      expect(
        grantReads.every(
          (event) => event.command.readConcern?.level === "linearizable"
        )
      ).toBe(true)
      events.length = 0
      await RolePermissionMongoRepository.getInstance().replacePermissions(
        churchId,
        roleId,
        []
      )
      await expect(
        security.authorizeTool(verified!, requirement)
      ).rejects.toMatchObject({ name: "MCP_PERMISSION_DENIED" })
      const write = events.find(
        (event) =>
          event.commandName === "delete" &&
          event.command.delete === "role_permissions"
      )
      expect(write?.command.writeConcern?.w).toBe("majority")
      expect(write?.command.writeConcern?.j).toBe(true)
      expect(await cache.get(cacheKey)).toEqual(cached)
      await RolePermissionMongoRepository.getInstance().replacePermissions(
        churchId,
        roleId,
        [permissionId]
      )
      await UserAssignmentMongoRepository.getInstance().assignRoles(
        churchId,
        userId,
        []
      )
      await expect(
        security.authorizeTool(verified!, requirement)
      ).rejects.toMatchObject({ name: "MCP_PERMISSION_DENIED" })
      await UserAssignmentMongoRepository.getInstance().assignRoles(
        churchId,
        userId,
        [roleId]
      )
      await PermissionMongoRepository.getInstance().delete({ permissionId })
      await expect(
        security.authorizeTool(verified!, requirement)
      ).rejects.toMatchObject({ name: "MCP_PERMISSION_DENIED" })
      await PermissionMongoRepository.getInstance().upsert(
        Permission.create({
          permissionId,
          module: "synthetic",
          action: "read",
          description: "Synthetic",
          isSystem: false,
        })
      )
      expect(await security.authorizeTool(verified!, requirement)).toEqual({
        userId,
        churchId,
        grantId: verified!.grantId,
        clientId: verified!.clientId,
      })
      const church = await ChurchMongoRepository.getInstance().one({ churchId })
      church!.setStatus(ChurchStatus.DISABLED)
      await ChurchMongoRepository.getInstance().upsert(church!)
      expect(
        await security.verifyAccessToken(issued.access_token, client.verifier)
      ).toBeNull()
      await expect(
        security.authorizeTool(verified!, requirement)
      ).rejects.toMatchObject({ name: "MCP_IDENTITY_NOT_ALLOWED" })
      church!.setStatus(ChurchStatus.ACTIVE)
      await ChurchMongoRepository.getInstance().upsert(church!)
      const user = await UserMongoRepository.getInstance().one({ userId })
      user!.disable()
      await UserMongoRepository.getInstance().upsert(user!)
      expect(
        await security.verifyAccessToken(issued.access_token, client.verifier)
      ).toBeNull()
      expect(
        (
          await token({
            grant_type: "refresh_token",
            client_id: client.client.clientId,
            refresh_token: issued.refresh_token,
          })
        ).status
      ).toBe(400)
      await expect(
        security.authorizeTool(verified!, requirement)
      ).rejects.toMatchObject({ name: "MCP_IDENTITY_NOT_ALLOWED" })
      expect(await cache.get(cacheKey)).toEqual(cached)
    } finally {
      actual.off("commandStarted", record)
    }
  }, 25000)

  it("denies consent and preregistration using an already-valid session after the current user is disabled", async () => {
    security = await McpSecurity.open(config)
    const registrar = await session()
    const registered = await register(registrar)
    const flow = await begin(registered.client.clientId)
    const user = await UserMongoRepository.getInstance().one({ userId })
    user!.disable()
    await UserMongoRepository.getInstance().upsert(user!)
    expect((await consent(flow)).status).toBe(400)
    expect(await auth.collection("verification").countDocuments()).toBe(0)
    await expect(register(registrar)).rejects.toThrow()
  }, 15000)

  it("invalidates the composition when the validated singleton is replaced and closes only the OAuth pool", async () => {
    security = await McpSecurity.open(config)
    const policy = await McpMongoPolicy.open()
    const before = await MongoClientFactory.createClient()
    await MongoClientFactory.closeClient()
    const replacement = await MongoClientFactory.createClient()
    expect(replacement).not.toBe(before)
    await expect(policy.assertCurrent()).rejects.toThrow("client replaced")
    await expect(security.metadata()).rejects.toThrow("client replaced")
    await expect(security.login({ email, password })).rejects.toThrow(
      "client replaced"
    )
    await security.close()
    await security.close()
    expect(await MongoClientFactory.createClient()).toBe(replacement)
    expect((await replacement.db().command({ ping: 1 })).ok).toBe(1)
    await expect(security.metadata()).rejects.toThrow("security closed")
  }, 15000)
})
