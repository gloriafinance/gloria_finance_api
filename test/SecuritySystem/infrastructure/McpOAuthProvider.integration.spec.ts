import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test"
import { randomUUID, randomBytes, createHash } from "node:crypto"
import {
  MongoClient,
  ObjectId,
  type Db,
  type CommandStartedEvent,
} from "mongodb"
import { APIError } from "better-auth/api"
import { InvalidPassword } from "@/SecuritySystem/domain"
import { MongoClientFactory } from "@abejarano/ts-mongodb-criteria"
import { User } from "@/SecuritySystem/domain/User"
import { Church } from "@/Church/domain/Church"
import { ChurchStatus } from "@/Church/domain/enums/ChurchStatus.enum"
import { UserMongoRepository } from "@/SecuritySystem/infrastructure/persistence/UserMongoRepository"
import { FindChurchById } from "@/Church/applications/church/FindChurchById"
import { ChurchMongoRepository } from "@/Church/infrastructure/persistence/ChurchMongoRepository"
import { MakeLogin } from "@/SecuritySystem/applications/MakeLogin"
import { PasswordAdapter } from "@/SecuritySystem/infrastructure/adapters/Password.adapter"
import { ResolveMcpIdentity } from "@/SecuritySystem/applications/mcp/ResolveMcpIdentity"
import { AuthenticateMcpUser } from "@/SecuritySystem/applications/mcp/AuthenticateMcpUser"
import { McpOAuthProvider } from "@/SecuritySystem/infrastructure/oauth/McpOAuthProvider"
import { ListMcpConnections } from "@/SecuritySystem/applications/mcp/ListMcpConnections"
import { McpAuthorizationLifecycle } from "@/SecuritySystem/applications/mcp/McpAuthorizationLifecycle"
import { McpAuthorizationAttemptMongoRepository } from "@/SecuritySystem/infrastructure/persistence/McpAuthorizationAttemptMongoRepository"
import { McpGrantMongoRepository } from "@/SecuritySystem/infrastructure/persistence/McpGrantMongoRepository"
import {
  McpAttemptStatus,
  McpAuthorizationAttempt,
} from "@/SecuritySystem/domain/McpAuthorizationAttempt"
import { McpGrantStatus, McpGrant } from "@/SecuritySystem/domain/McpGrant"
import {
  interactionRedirect,
  callbackRedirect,
} from "@/SecuritySystem/infrastructure/oauth/McpOAuthResponse"
import { authorizationRequest } from "@/SecuritySystem/infrastructure/oauth/McpOAuthRequest"
import {
  readMcpMongoTopology,
  type McpMongoTopology,
} from "@/SecuritySystem/infrastructure/persistence/McpMongoPolicy"
import type { McpOAuthConfig } from "@/SecuritySystem/infrastructure/oauth/McpOAuthConfig"

const testMongoUri = process.env.MONGO_TEST_URI
const suite = testMongoUri ? describe : describe.skip
const operator = {
  userId: "urn:user:synthetic-operator",
  email: "operator@example.test",
}
const ordinary = {
  userId: "urn:user:synthetic-ordinary",
  email: "ordinary@example.test",
}
const disabled = {
  userId: "urn:user:synthetic-disabled",
  email: "disabled@example.test",
}
const disabledChurch = {
  userId: "urn:user:synthetic-church-disabled",
  email: "church-disabled@example.test",
}
const password = "synthetic-password-not-a-real-credential"
const scopes = ["context:read", "offline_access"]
const host = {
  kind: "host" as const,
  name: "Synthetic public host",
  redirectUris: ["https://host.example.test/oauth/callback"],
  applicationType: "web" as const,
  authMethod: "none" as const,
  scopes,
}
const verifier = {
  kind: "resource-verifier" as const,
  name: "Synthetic verifier",
  redirectUri: "https://resource.example.test/oauth/callback",
}

suite("MCP OAuth provider infrastructure (real MongoDB replica set)", () => {
  let client: MongoClient
  let erpDb: Db
  let authDb: Db
  let provider: McpOAuthProvider
  let config: McpOAuthConfig
  let topology: McpMongoTopology
  let dependencies: {
    authentication: AuthenticateMcpUser
    identity: ResolveMcpIdentity
    lifecycle: McpAuthorizationLifecycle
    findChurch: FindChurchById
    listConnections: ListMcpConnections
  }
  const previousUri = process.env.MONGO_URI

  beforeAll(async () => {
    const uri = new URL(testMongoUri!)
    uri.pathname =
      "/gloria_mcp_oauth_test_" + randomUUID().replaceAll("-", "").slice(0, 16)
    // Deliberately weaker ERP defaults: auth Storage must override.
    uri.searchParams.set("w", "1")
    uri.searchParams.set("readPreference", "secondaryPreferred")
    uri.searchParams.set("monitorCommands", "true")
    process.env.MONGO_URI = uri.toString()
    // Fixture resets must be majority-acknowledged: otherwise the AS
    // majority snapshot can still see a previous test's deleted projection.
    client = await new MongoClient(uri.toString(), {
      readPreference: "primary",
      readConcern: { level: "majority" },
      writeConcern: { w: "majority", journal: true, wtimeoutMS: 5000 },
    }).connect()
    erpDb = client.db()
    authDb = client.db(erpDb.databaseName + "_mcp_oauth")
    const hello = await erpDb.admin().command({ hello: 1 })
    expect(hello.setName).toBeDefined()

    const passwordAdapter = new PasswordAdapter()
    const hash = await passwordAdapter.encrypt(password)
    for (const item of [operator, ordinary, disabled, disabledChurch]) {
      const user = User.fromPrimitives({
        ...item,
        churchId: item === disabledChurch ? "church-disabled" : "church-active",
        password: hash,
        name: item.email,
        createdAt: new Date(),
        isActive: item !== disabled,
        isSuperUser: item === ordinary,
        isTelegramBotConnected: false,
      })
      await erpDb
        .collection(User.collectionName())
        .insertOne(user.toPrimitives())
    }
    for (const [churchId, status] of [
      ["church-active", ChurchStatus.ACTIVE],
      ["church-disabled", ChurchStatus.DISABLED],
      ["church-other", ChurchStatus.ACTIVE],
    ] as const) {
      await erpDb
        .collection(Church.collectionName())
        .insertOne(Church.fromPrimitives({ churchId, status }).toPrimitives())
    }

    const users = UserMongoRepository.getInstance()
    const churches = ChurchMongoRepository.getInstance()
    const identity = new ResolveMcpIdentity(users, churches)
    dependencies = {
      identity,
      findChurch: new FindChurchById(churches),
      listConnections: new ListMcpConnections(
        McpGrantMongoRepository.getInstance(),
        identity
      ),
      lifecycle: new McpAuthorizationLifecycle(
        McpAuthorizationAttemptMongoRepository.getInstance(),
        McpGrantMongoRepository.getInstance(),
        identity
      ),
      authentication: new AuthenticateMcpUser(
        new MakeLogin(users, passwordAdapter),
        identity
      ),
    }
    config = {
      mongoUri: uri.toString(),
      issuer: "https://gloria.example.test/oauth",
      resource: "https://gloria.example.test/mcp",
      loginPage: "https://gloria.example.test/login",
      consentPage: "https://gloria.example.test/consent",
      scopes,
      operatorUserIds: [operator.userId],
      secret: randomBytes(32).toString("hex"),
    }
    topology = await readMcpMongoTopology(client)
    provider = await McpOAuthProvider.open(config, dependencies, topology)
  }, 15000)

  beforeEach(async () => {
    await erpDb.collection(McpGrant.collectionName()).deleteMany({})
    await erpDb
      .collection(McpAuthorizationAttempt.collectionName())
      .deleteMany({})
    for (const collection of [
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
    ]) {
      await authDb.collection(collection).deleteMany({})
    }
  })

  afterAll(async () => {
    await provider?.close()
    await MongoClientFactory.closeClient()
    await authDb?.dropDatabase()
    await erpDb?.dropDatabase()
    await client?.close()
    if (previousUri === undefined) delete process.env.MONGO_URI
    else process.env.MONGO_URI = previousUri
  })

  async function login(email: string): Promise<Headers> {
    const result = await provider.login({ email, password })
    expect(result.status).toBe(200)
    const cookie = result.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ")
    expect(cookie).toContain("gloria_mcp")
    expect(
      result.headers
        .getSetCookie()
        .some((value) => value.includes("HttpOnly") && value.includes("Secure"))
    ).toBe(true)
    return new Headers({ cookie })
  }

  it("initializes the dedicated schema and resource, advertises restricted standard OAuth without a handler", async () => {
    expect("handler" in provider).toBe(false)
    expect("api" in provider).toBe(false)
    const metadata = await provider.metadata()
    expect(metadata.issuer).toBe(config.issuer)
    expect(metadata.grant_types_supported).toEqual([
      "authorization_code",
      "refresh_token",
    ])
    expect(metadata.code_challenge_methods_supported).toEqual(["S256"])
    expect(metadata.token_endpoint_auth_methods_supported).toEqual([
      "none",
      "client_secret_post",
    ])
    expect(metadata.registration_endpoint).toBeUndefined()
    expect(
      (
        await authDb
          .collection("oauthResource")
          .findOne({ identifier: config.resource })
      )?.allowedScopes
    ).toEqual(scopes)
    const collections = (await authDb.listCollections().toArray()).map(
      (item) => item.name
    )
    expect(collections).not.toContain(User.collectionName())
    expect(collections).not.toContain(Church.collectionName())
    expect(
      (await erpDb.listCollections().toArray()).some((item) =>
        item.name.startsWith("oauth")
      )
    ).toBe(false)
    for (const [table, field] of [
      ["user", "email"],
      ["session", "token"],
      ["oauthClient", "clientId"],
      ["oauthResource", "identifier"],
      ["oauthAccessToken", "token"],
      ["oauthRefreshToken", "token"],
    ]) {
      expect(
        await authDb.collection(table!).listIndexes().toArray()
      ).toContainEqual(
        expect.objectContaining({ key: { [field!]: 1 }, unique: true })
      )
    }
    expect(
      await authDb.collection("oauthClientResource").listIndexes().toArray()
    ).toContainEqual(
      expect.objectContaining({
        key: { clientId: 1, resourceId: 1 },
        unique: true,
      })
    )
  })

  it("authenticates via actual Gloria login and projects only the immutable ID without credentials", async () => {
    await login(operator.email)
    await login(operator.email)
    const rows = await authDb.collection("user").find({}).toArray()
    expect(rows).toHaveLength(1)
    expect(rows[0]?._id).toBe(operator.userId)
    expect(rows[0]?.email).toEndWith("@gloria.invalid")
    expect(rows[0]?.email).not.toBe(operator.email)
    expect(rows[0]).not.toHaveProperty("password")
    expect(rows[0]).not.toHaveProperty("churchId")
    expect(await authDb.collection("account").countDocuments()).toBe(0)
    expect(
      await authDb
        .collection("session")
        .countDocuments({ userId: operator.userId })
    ).toBe(2)
    expect(
      (
        await erpDb
          .collection(User.collectionName())
          .findOne({ userId: operator.userId })
      )?.lastLogin
    ).toBeInstanceOf(Date)
  })

  it("does not overwrite disable, password change, email change, deletion or replacement during password verification", async () => {
    const users = UserMongoRepository.getInstance()
    const passwords = new PasswordAdapter()
    const hash = await passwords.encrypt(password)
    const newHash = await passwords.encrypt("synthetic-replacement-password")
    const collection = erpDb.collection(User.collectionName())

    for (const mutation of [
      "disable",
      "password",
      "email",
      "delete",
      "replace",
    ] as const) {
      const userId = "race-" + randomUUID()
      const email = userId + "@example.test"
      const fixture = User.fromPrimitives({
        userId,
        email,
        churchId: "church-active",
        password: hash,
        name: "Synthetic race user",
        createdAt: new Date(),
        isActive: true,
        isTelegramBotConnected: false,
      }).toPrimitives()
      const { insertedId } = await collection.insertOne(fixture)
      // The actual bcrypt succeeds, then a deterministic concurrent mutation
      // wins before the login success CAS, not merely a mocked CAS rejection.
      const login = new MakeLogin(users, {
        encrypt: passwords.encrypt.bind(passwords),
        check: async (value, expectedHash) => {
          const valid = await passwords.check(value, expectedHash)
          expect(valid).toBe(true)
          if (mutation === "disable") {
            await collection.updateOne(
              { _id: insertedId },
              { $set: { isActive: false } }
            )
          } else if (mutation === "password") {
            await collection.updateOne(
              { _id: insertedId },
              { $set: { password: newHash } }
            )
          } else if (mutation === "email") {
            await collection.updateOne(
              { _id: insertedId },
              { $set: { email: "new-" + email } }
            )
          } else {
            await collection.deleteOne({ _id: insertedId })
            if (mutation === "replace")
              await collection.insertOne({
                ...fixture,
                _id: new ObjectId(),
                name: "Replacement",
              })
          }
          return valid
        },
      })

      await expect(login.execute(email, password)).rejects.toBeInstanceOf(
        InvalidPassword
      )
      const persisted = await collection.findOne({ userId })
      if (mutation === "delete") {
        expect(persisted).toBeNull()
        continue
      }
      expect(persisted?.lastLogin == null).toBe(true)
      if (mutation === "disable") expect(persisted?.isActive).toBe(false)
      if (mutation === "password") expect(persisted?.password).toBe(newHash)
      if (mutation === "email") expect(persisted?.email).toBe("new-" + email)
      if (mutation === "replace") {
        expect(persisted?._id.toString()).not.toBe(insertedId.toString())
        expect(persisted?.name).toBe("Replacement")
      }
    }
  })

  it("successful password login preserves concurrent profile changes and returns the post-write user", async () => {
    const users = UserMongoRepository.getInstance()
    const passwords = new PasswordAdapter()
    const hash = await passwords.encrypt(password)
    const userId = "race-ok-" + randomUUID()
    const email = userId + "@example.test"
    const collection = erpDb.collection(User.collectionName())
    await collection.insertOne(
      User.fromPrimitives({
        userId,
        email,
        churchId: "church-active",
        password: hash,
        name: "Before",
        isActive: true,
        isSuperUser: false,
        createdAt: new Date(),
      }).toPrimitives()
    )
    const login = new MakeLogin(users, {
      encrypt: passwords.encrypt.bind(passwords),
      check: async (value, expectedHash) => {
        const valid = await passwords.check(value, expectedHash)
        await collection.updateOne(
          { userId },
          { $set: { name: "After", isSuperUser: true, memberId: "member-new" } }
        )
        return valid
      },
    })
    const driver = await MongoClientFactory.createClient()
    const commands: CommandStartedEvent[] = []
    const capture = (event: CommandStartedEvent) => {
      if (
        event.commandName === "findAndModify" &&
        event.command.findAndModify === User.collectionName()
      ) {
        commands.push(event)
      }
    }
    driver.on("commandStarted", capture)
    let authenticated: User
    try {
      authenticated = await login.execute(email, password)
    } finally {
      driver.off("commandStarted", capture)
    }
    expect(commands).toHaveLength(1)
    expect(commands[0]?.command.writeConcern).toMatchObject({
      w: "majority",
      j: true,
      wtimeout: 5000,
    })
    expect(commands[0]?.command.update).toEqual({
      $set: { lastLogin: expect.any(Date) },
    })
    expect(commands[0]?.command.upsert).toBe(false)
    expect(authenticated.getName()).toBe("After")
    expect(authenticated.isSuperUser).toBe(true)
    expect(authenticated.getMemberId()).toBe("member-new")
    expect(authenticated.toPrimitives().lastLogin).toBeInstanceOf(Date)
    expect(await collection.findOne({ userId })).toMatchObject({
      name: "After",
      isSuperUser: true,
      memberId: "member-new",
      password: hash,
      lastLogin: expect.any(Date),
    })
  })

  it("collapses concurrent login projections to one exact identity", async () => {
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        provider.login({ email: operator.email, password })
      )
    )
    expect(results.every((result) => result.status === 200)).toBe(true)
    expect(await authDb.collection("user").countDocuments()).toBe(1)
    expect(
      await authDb
        .collection("session")
        .countDocuments({ userId: operator.userId })
    ).toBe(6)
    expect(await authDb.collection("account").countDocuments()).toBe(0)
  })

  it("does not recover from a non-duplicate projection write error", async () => {
    // Actual Mongo validation rejection (121), not a duplicate key.
    await authDb.command({
      collMod: "user",
      validator: { name: { $eq: "cannot-match-projected-user" } },
      validationLevel: "strict",
    })
    // Profile only this synthetic provider DB to prove that the failed insert
    // does not cause a second identity lookup (no fallback on error 121).
    await authDb.command({ profile: 2 })
    const started = new Date()
    try {
      const result = await provider.login({ email: operator.email, password })
      expect(result.status).toBe(503)
      expect(await result.text()).toContain("Gloria session unavailable")
      expect(await authDb.collection("user").countDocuments()).toBe(0)
      expect(await authDb.collection("session").countDocuments()).toBe(0)
      const reads = await authDb
        .collection("system.profile")
        .find({
          ts: { $gte: started },
          ns: authDb.databaseName + ".user",
          "command.aggregate": "user",
        })
        .toArray()
      expect(
        reads.filter(
          (entry) =>
            entry.command?.pipeline?.[0]?.$match?._id === operator.userId
        )
      ).toHaveLength(1)
    } finally {
      await authDb.command({ profile: 0 })
      await authDb.command({ collMod: "user", validator: {} })
    }
  })

  it("rejects bad credentials, disabled identity and inactive church without a projection or session", async () => {
    for (const [email, suppliedPassword] of [
      [operator.email, "wrong"],
      ["missing@example.test", password],
      [disabled.email, password],
      [disabledChurch.email, password],
    ]) {
      const response = await provider.login({
        email: email!,
        password: suppliedPassword!,
      })
      expect(response.status).toBe(401)
      const body = await response.text()
      expect(body).not.toContain(suppliedPassword!)
      expect(body).not.toContain(email!)
      expect(body).toContain("Invalid Gloria credentials")
    }
    expect(await authDb.collection("user").countDocuments()).toBe(0)
    expect(await authDb.collection("session").countDocuments()).toBe(0)
  })

  it("requires an operator session and current Gloria identity for preregistration", async () => {
    await expect(provider.preregister(new Headers(), host)).rejects.toThrow()
    const ordinarySession = await login(ordinary.email)
    await expect(provider.preregister(ordinarySession, host)).rejects.toThrow()
    const operatorSession = await login(operator.email)
    await erpDb
      .collection(User.collectionName())
      .updateOne({ userId: operator.userId }, { $set: { isActive: false } })
    try {
      await expect(
        provider.preregister(operatorSession, host)
      ).rejects.toThrow()
      expect(await authDb.collection("oauthClient").countDocuments()).toBe(0)
    } finally {
      await erpDb
        .collection(User.collectionName())
        .updateOne({ userId: operator.userId }, { $set: { isActive: true } })
    }
  })

  it("preregisters public host and confidential verifier with exact resource links, PKCE and secret protection", async () => {
    const operatorSession = await login(operator.email)
    const publicClient = await provider.preregister(operatorSession, host)
    const confidential = await provider.preregister(operatorSession, verifier)
    expect(publicClient).toMatchObject({ kind: "host", authMethod: "none" })
    expect(publicClient).not.toHaveProperty("clientSecret")
    expect(confidential.kind).toBe("resource-verifier")
    expect(confidential.authMethod).toBe("client_secret_post")
    if (!("clientSecret" in confidential))
      throw new Error("Expected confidential registration")
    expect(confidential.clientSecret.length).toBeGreaterThan(20)
    const publicRow = await authDb
      .collection("oauthClient")
      .findOne({ clientId: publicClient.clientId })
    const confidentialRow = await authDb
      .collection("oauthClient")
      .findOne({ clientId: confidential.clientId })
    expect(publicRow).toMatchObject({
      redirectUris: host.redirectUris,
      tokenEndpointAuthMethod: "none",
      requirePKCE: true,
      skipConsent: false,
      grantTypes: ["authorization_code", "refresh_token"],
    })
    expect(confidentialRow).toMatchObject({
      redirectUris: [verifier.redirectUri],
      tokenEndpointAuthMethod: "client_secret_post",
      requirePKCE: true,
      skipConsent: false,
      grantTypes: ["authorization_code"],
    })
    expect(publicRow?.clientSecret == null).toBe(true)
    expect(confidentialRow?.clientSecret).toBeDefined()
    expect(confidentialRow?.clientSecret).not.toBe(confidential.clientSecret)
    expect(JSON.parse(confidentialRow?.metadata)).toMatchObject({
      gloria_client_kind: "resource-verifier",
    })
    expect(
      await authDb.collection("oauthClientResource").countDocuments()
    ).toBe(2)
    expect(await authDb.collection("oauthAccessToken").countDocuments()).toBe(0)
    expect(await authDb.collection("oauthRefreshToken").countDocuments()).toBe(
      0
    )
    expect(await authDb.collection("verification").countDocuments()).toBe(0)
  })

  it("rejects unapproved scopes, injected registration fields and insecure verifier redirect", async () => {
    const session = await login(operator.email)
    await expect(
      provider.preregister(session, { ...host, scopes: ["not-allowed"] })
    ).rejects.toThrow()
    const injected = { ...host, skipConsent: true }
    await expect(provider.preregister(session, injected)).rejects.toThrow()
    await expect(
      provider.preregister(session, {
        ...verifier,
        redirectUri: "http://resource.example.test/callback",
      })
    ).rejects.toThrow()
    await expect(
      provider.preregister(session, {
        ...host,
        redirectUris: ["http://host.example.test/callback"],
      })
    ).rejects.toThrow()
    expect(await authDb.collection("oauthClient").countDocuments()).toBe(0)
  })

  it("rejects executable and reserved callback schemes for web and native registrations, while preserving native loopback", async () => {
    const session = await login(operator.email)
    // Use the actual operator/preregistration path to Better Auth 1.7.32;
    // never navigate to any of these strings in a browser.
    for (const applicationType of ["web", "native"] as const) {
      for (const redirectUri of [
        "javascript:alert(1)",
        "javascript://synthetic.test/callback",
        "data:text/plain,synthetic",
        "data://synthetic.test/callback",
        "file:///synthetic/callback",
        "file://synthetic.test/callback",
        "blob:https://synthetic.test/callback",
        "blob://synthetic.test/callback",
      ]) {
        await expect(
          provider.preregister(session, {
            ...host,
            applicationType,
            redirectUris: [redirectUri],
          })
        ).rejects.toThrow()
      }
    }
    expect(await authDb.collection("oauthClient").countDocuments()).toBe(0)
    expect(
      await authDb.collection("oauthClientResource").countDocuments()
    ).toBe(0)
    const loopback = "http://127.0.0.1:49152/oauth/callback"
    const client = await provider.preregister(session, {
      ...host,
      applicationType: "native",
      redirectUris: [loopback],
    })
    expect(
      (
        await authDb
          .collection("oauthClient")
          .findOne({ clientId: client.clientId })
      )?.redirectUris
    ).toEqual([loopback])
    // Simulate legacy/corrupt persisted redirect configuration. Reject before
    // allocating an attempt, and independently at the final callback guard.
    for (const redirectUri of [
      "javascript:alert(1)",
      "data:text/plain,synthetic",
      "file:///synthetic/callback",
      "blob:https://synthetic.test/callback",
    ]) {
      await authDb
        .collection("oauthClient")
        .updateOne(
          { clientId: client.clientId },
          { $set: { redirectUris: [redirectUri] } }
        )
      const state = randomUUID()
      const challenge = createHash("sha256")
        .update(randomBytes(32))
        .digest("base64url")
      const url = new URL(config.issuer + "/oauth2/authorize")
      url.search = new URLSearchParams({
        response_type: "code",
        client_id: client.clientId,
        redirect_uri: redirectUri,
        resource: config.resource,
        scope: scopes.join(" "),
        code_challenge: challenge,
        code_challenge_method: "S256",
        state,
      }).toString()
      const response = await provider.handle(new Request(url))
      expect(response.status).toBe(400)
      expect(response.headers.get("location")).toBeNull()
      expect(await response.json()).toEqual({ error: "invalid_request" })
      const expected = authorizationRequest(url.searchParams, config.resource)
      const target = new URL(redirectUri)
      target.searchParams.set("code", "synthetic-code")
      target.searchParams.set("state", state)
      target.searchParams.set("iss", config.issuer)
      await expect(
        callbackRedirect(
          Response.json({ redirect: true, url: target.href }),
          expected,
          config.issuer,
          true
        )
      ).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(
      await erpDb
        .collection(McpAuthorizationAttempt.collectionName())
        .countDocuments()
    ).toBe(0)
  })

  it("rolls back a provider client registration when its resource-link write fails", async () => {
    const session = await login(operator.email)
    await provider.preregister(session, host)
    // Force a real transaction failure on the second write (link).
    const links = authDb.collection("oauthClientResource")
    await links.createIndex(
      { resourceId: 1 },
      { unique: true, name: "test_force_link_failure" }
    )
    try {
      const before = await client.db("admin").command({ serverStatus: 1 })
      let failure: unknown
      try {
        await provider.preregister(session, verifier)
      } catch (error) {
        failure = error
      }
      expect(failure).toBeInstanceOf(APIError)
      expect((failure as APIError).statusCode).not.toBe(401)
      const after = await client.db("admin").command({ serverStatus: 1 })
      expect(Number(after.transactions.totalAborted)).toBeGreaterThan(
        Number(before.transactions.totalAborted)
      )
      expect(await authDb.collection("oauthClient").countDocuments()).toBe(1)
      expect(await links.countDocuments()).toBe(1)
    } finally {
      await links.dropIndex("test_force_link_failure")
    }
  })

  it("refuses an implicit default Mongo database before opening any auth namespace", async () => {
    const uri = new URL(config.mongoUri)
    uri.pathname = "/"
    const implicit = client.db("test_mcp_oauth")
    const before = await implicit
      .listCollections({}, { nameOnly: true })
      .toArray()
    await expect(
      McpOAuthProvider.open(
        { ...config, mongoUri: uri.toString() },
        dependencies,
        topology
      )
    ).rejects.toThrow("explicit ERP database")
    expect(
      await implicit.listCollections({}, { nameOnly: true }).toArray()
    ).toEqual(before)
  })

  it("fails startup for an incompatible existing provider index, not just a logged warning", async () => {
    const uri = new URL(config.mongoUri)
    uri.pathname =
      "/gloria_mcp_oauth_bad_" + randomUUID().replaceAll("-", "").slice(0, 12)
    const incompatible = client.db(uri.pathname.slice(1) + "_mcp_oauth")
    await incompatible
      .collection("oauthClient")
      .createIndex(
        { clientId: 1 },
        { name: "oauthClient_clientId_uidx", unique: false }
      )
    try {
      await expect(
        McpOAuthProvider.open(
          { ...config, mongoUri: uri.toString() },
          dependencies,
          { ...topology, database: uri.pathname.slice(1) }
        )
      ).rejects.toThrow("index initialization failed")
    } finally {
      await incompatible.dropDatabase()
    }
  })

  it("refuses to open if the persisted resource policy differs from the explicit configuration", async () => {
    const resources = authDb.collection("oauthResource")
    await resources.updateOne(
      { identifier: config.resource },
      { $set: { allowedScopes: ["wrong:scope"] } }
    )
    try {
      await expect(
        McpOAuthProvider.open(config, dependencies, topology)
      ).rejects.toThrow("MCP OAuth provider initialization failed")
    } finally {
      await resources.updateOne(
        { identifier: config.resource },
        { $set: { allowedScopes: scopes } }
      )
    }
  })

  it("fails closed on invalid config without exposing submitted secrets", async () => {
    await expect(
      McpOAuthProvider.open(
        { ...config, issuer: "http://not-https.example.test" },
        dependencies,
        topology
      )
    ).rejects.toThrow("Invalid MCP OAuth configuration")
    await expect(
      McpOAuthProvider.open(
        { ...config, issuer: "not-a-url" },
        dependencies,
        topology
      )
    ).rejects.toThrow("Invalid MCP OAuth configuration")
    const noPasswordAuthority = new AuthenticateMcpUser(
      {
        execute: async () => {
          throw new Error("synthetic-internal-secret-never-return")
        },
      },
      dependencies.identity
    )
    const isolated = await McpOAuthProvider.open(
      config,
      {
        ...dependencies,
        authentication: noPasswordAuthority,
      },
      topology
    )
    try {
      const response = await isolated.login({ email: operator.email, password })
      expect(response.status).toBe(503)
      const body = await response.text()
      expect(body).toContain("Gloria authentication unavailable")
      expect(body).not.toContain("synthetic-internal-secret-never-return")
      expect(body).not.toContain(password)
      expect(await authDb.collection("session").countDocuments()).toBe(0)
    } finally {
      await isolated.close()
    }
  })
  type PilotClient = { clientId: string; clientSecret?: string }
  type OAuthFlow = {
    cookie: Headers
    signed: string
    attemptId: string
    verifier: string
    challenge: string
    state: string
    client: PilotClient
  }

  async function pilot() {
    const operatorSession = await login(operator.email)
    const hostClient = await provider.preregister(operatorSession, host)
    const verifierClient = await provider.preregister(operatorSession, verifier)
    if (!("clientSecret" in verifierClient))
      throw new Error("Verifier secret required")
    return {
      hostClient,
      verifierClient: {
        clientId: verifierClient.clientId,
        clientSecret: verifierClient.clientSecret,
      },
    }
  }

  async function redirect(response: Response): Promise<URL> {
    const location = response.headers.get("location")
    if (location) return new URL(location)
    const body = (await response.json()) as { url?: string }
    if (!body.url) throw new Error("OAuth redirect missing: " + response.status)
    return new URL(body.url)
  }

  async function submitJson(
    target: string,
    body: Record<string, unknown>,
    cookie?: Headers,
    instance = provider
  ): Promise<Response> {
    const headers = new Headers(cookie)
    headers.set("content-type", "application/json")
    headers.set("accept", "application/json")
    headers.set("origin", new URL(config.issuer).origin)
    return instance.handle(
      new Request(config.issuer + target, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      })
    )
  }

  async function openFlow(
    hostClient: PilotClient,
    instance = provider,
    redirectUri = host.redirectUris[0]!,
    omitResource = false,
    requestedScopes = scopes
  ): Promise<OAuthFlow> {
    const verifierValue = randomBytes(32).toString("base64url")
    const challenge = createHash("sha256")
      .update(verifierValue)
      .digest("base64url")
    const state = omitResource
      ? randomBytes(384).toString("base64url")
      : randomUUID()
    const url = new URL(config.issuer + "/oauth2/authorize")
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: hostClient.clientId,
      redirect_uri: redirectUri,
      resource: config.resource,
      scope: requestedScopes.join(" "),
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
      ui_locales: "en-US",
    }).toString()
    if (omitResource) url.searchParams.delete("resource")
    const initial = await instance.handle(
      new Request(url.toString(), { headers: { accept: "text/html" } })
    )
    const loginUrl = await redirect(initial)
    expect(loginUrl.pathname).toBe("/login")
    expect(loginUrl.searchParams.getAll("resource")).toEqual([config.resource])
    expect(loginUrl.searchParams.get("ui_locales")).toBe("en-US")
    const loginResult = await submitJson(
      "/gloria/login",
      {
        email: ordinary.email,
        password,
        oauth_query: loginUrl.search.slice(1),
      },
      undefined,
      instance
    )
    const cookie = new Headers({
      cookie: loginResult.headers
        .getSetCookie()
        .map((value) => value.split(";")[0])
        .join("; "),
    })
    const consentUrl = await redirect(loginResult)
    expect(consentUrl.pathname).toBe("/consent")
    expect(consentUrl.searchParams.getAll("resource")).toEqual([
      config.resource,
    ])
    const id = consentUrl.searchParams.get("gloria_attempt")
    expect(id).toBeTruthy()
    return {
      cookie,
      signed: consentUrl.search.slice(1),
      attemptId: id!,
      verifier: verifierValue,
      challenge,
      state,
      client: hostClient,
    }
  }

  async function approve(
    flow: OAuthFlow,
    instance = provider,
    selectedScopes = scopes
  ) {
    const response = await submitJson(
      "/oauth2/consent",
      {
        accept: true,
        scope: selectedScopes.join(" "),
        oauth_query: flow.signed,
      },
      flow.cookie,
      instance
    )
    const target = await redirect(response)
    expect(target.origin + target.pathname).toBe(host.redirectUris[0])
    expect(target.searchParams.get("state")).toBe(flow.state)
    expect(target.searchParams.get("iss")).toBe(config.issuer)
    const code = target.searchParams.get("code")
    expect(code).toBeTruthy()
    return code!
  }

  async function tokenRequest(
    fields: Record<string, string>,
    instance = provider,
    omitResource = false
  ): Promise<Response> {
    const body = new URLSearchParams({ resource: config.resource, ...fields })
    if (omitResource) body.delete("resource")
    return instance.handle(
      new Request(config.issuer + "/oauth2/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
      })
    )
  }

  async function exchange(
    flow: OAuthFlow,
    code: string,
    options: Record<string, string> = {},
    omitResource = false
  ) {
    const response = await tokenRequest(
      {
        grant_type: "authorization_code",
        client_id: flow.client.clientId,
        redirect_uri: host.redirectUris[0]!,
        code,
        code_verifier: flow.verifier,
        ...options,
      },
      provider,
      omitResource
    )
    return response
  }

  async function issued(response: Response) {
    if (response.status !== 200)
      throw new Error(
        "Token exchange failed " +
          response.status +
          " " +
          (await response.text())
      )
    const body = (await response.json()) as {
      access_token: string
      refresh_token: string
      scope: string
    }
    expect(body.access_token).toBeTruthy()
    expect(body.refresh_token).toBeTruthy()
    return body
  }

  async function refresh(
    client: PilotClient,
    refreshToken: string,
    omitResource = false
  ) {
    return tokenRequest(
      {
        grant_type: "refresh_token",
        client_id: client.clientId,
        refresh_token: refreshToken,
      },
      provider,
      omitResource
    )
  }

  it("extends an existing host without widening its live grant or tokens; new scope requires consent", async () => {
    const { hostClient, verifierClient } = await pilot()
    const flow = await openFlow(hostClient)
    const original = await issued(await exchange(flow, await approve(flow)))
    const oldAuthorization = await provider.verifyAccessToken(
      original.access_token,
      verifierClient
    )
    expect(oldAuthorization?.scopes).toEqual(scopes)
    const oldGrants = await erpDb
      .collection(McpGrant.collectionName())
      .find({})
      .toArray()
    const oldTokens = await authDb
      .collection("oauthAccessToken")
      .find({})
      .toArray()
    const oldRefresh = await authDb
      .collection("oauthRefreshToken")
      .find({})
      .toArray()
    const existingClient = await authDb
      .collection("oauthClient")
      .findOne({ clientId: hostClient.clientId })
    const links = await authDb
      .collection("oauthClientResource")
      .find({})
      .toArray()
    const newScope = "mcp:income:record"
    const expandedScopes = [...scopes, newScope]
    const expanded = await McpOAuthProvider.open(
      { ...config, scopes: expandedScopes },
      dependencies,
      topology
    )
    try {
      const registrarResult = await expanded.login({
        email: operator.email,
        password,
      })
      const registrar = new Headers({
        cookie: registrarResult.headers
          .getSetCookie()
          .map((v) => v.split(";")[0])
          .join("; "),
      })
      expect(
        await expanded.extendHostScopes(registrar, {
          kind: "host-scope-update",
          clientId: hostClient.clientId,
          addScopes: [newScope],
        })
      ).toEqual({
        kind: "host-scope-update",
        clientId: hostClient.clientId,
        scopes: expandedScopes,
      })
      expect(await authDb.collection("oauthClient").countDocuments()).toBe(2)
      const after = await authDb
        .collection("oauthClient")
        .findOne({ clientId: hostClient.clientId })
      expect(after?._id).toEqual(existingClient?._id)
      expect(after?.redirectUris).toEqual(existingClient?.redirectUris)
      expect(after?.tokenEndpointAuthMethod).toEqual(
        existingClient?.tokenEndpointAuthMethod
      )
      expect(
        await authDb.collection("oauthClientResource").find({}).toArray()
      ).toEqual(links)
      expect(
        await erpDb.collection(McpGrant.collectionName()).find({}).toArray()
      ).toEqual(oldGrants)
      expect(
        await authDb.collection("oauthAccessToken").find({}).toArray()
      ).toEqual(oldTokens)
      expect(
        await authDb.collection("oauthRefreshToken").find({}).toArray()
      ).toEqual(oldRefresh)
      const stillOld = await expanded.verifyAccessToken(
        original.access_token,
        verifierClient
      )
      expect(stillOld?.scopes).toEqual(scopes)
      expect(stillOld?.grantId).toBe(oldAuthorization?.grantId)

      // A refresh cannot acquire the newly allowed scope.
      const attempted = await tokenRequest(
        {
          grant_type: "refresh_token",
          client_id: hostClient.clientId,
          refresh_token: original.refresh_token,
          scope: expandedScopes.join(" "),
        },
        expanded
      )
      expect(attempted.status).toBe(400)
      // Reconsent permits exactly one PENDING alongside the old ACTIVE.
      // A competing attempt cannot claim that pending generation.
      const denied = await openFlow(
        hostClient,
        expanded,
        host.redirectUris[0]!,
        false,
        expandedScopes
      )
      expect(
        await erpDb.collection(McpGrant.collectionName()).countDocuments({
          clientId: hostClient.clientId,
          status: McpGrantStatus.ACTIVE,
        })
      ).toBe(1)
      expect(
        await erpDb.collection(McpGrant.collectionName()).countDocuments({
          clientId: hostClient.clientId,
          status: McpGrantStatus.PENDING,
        })
      ).toBe(1)
      await expect(
        openFlow(
          hostClient,
          expanded,
          host.redirectUris[0]!,
          false,
          expandedScopes
        )
      ).rejects.toThrow()
      expect(
        await erpDb.collection(McpGrant.collectionName()).countDocuments({
          clientId: hostClient.clientId,
          status: McpGrantStatus.PENDING,
        })
      ).toBe(1)
      const rejection = await submitJson(
        "/oauth2/consent",
        {
          accept: false,
          scope: expandedScopes.join(" "),
          oauth_query: denied.signed,
        },
        denied.cookie,
        expanded
      )
      expect((await redirect(rejection)).searchParams.get("error")).toBe(
        "access_denied"
      )
      expect(
        (
          await expanded.verifyAccessToken(
            original.access_token,
            verifierClient
          )
        )?.grantId
      ).toBe(oldAuthorization?.grantId)
      const expired = await openFlow(
        hostClient,
        expanded,
        host.redirectUris[0]!,
        false,
        expandedScopes
      )
      await erpDb
        .collection(McpAuthorizationAttempt.collectionName())
        .updateOne(
          { attemptId: expired.attemptId },
          { $set: { expiresAt: new Date(0) } }
        )
      // The next authorization cleans only the expired PENDING, not the live grant.
      const fresh = await openFlow(
        hostClient,
        expanded,
        host.redirectUris[0]!,
        false,
        expandedScopes
      )
      expect(
        (
          await erpDb
            .collection(McpAuthorizationAttempt.collectionName())
            .findOne({ attemptId: expired.attemptId })
        )?.status
      ).toBe(McpAttemptStatus.CANCELLED)
      expect(
        (
          await expanded.verifyAccessToken(
            original.access_token,
            verifierClient
          )
        )?.grantId
      ).toBe(oldAuthorization?.grantId)
      // A new flow reached the consent page, not a code or token.
      expect(new URLSearchParams(fresh.signed).get("scope")).toBe(
        expandedScopes.join(" ")
      )
      const approved = await approve(fresh, expanded, expandedScopes)
      const current = await issued(
        await tokenRequest(
          {
            grant_type: "authorization_code",
            client_id: hostClient.clientId,
            redirect_uri: host.redirectUris[0]!,
            code: approved,
            code_verifier: fresh.verifier,
          },
          expanded
        )
      )
      const authorization = await expanded.verifyAccessToken(
        current.access_token,
        verifierClient
      )
      expect(authorization?.scopes).toEqual(expandedScopes)
      expect(authorization?.grantId).not.toBe(oldAuthorization?.grantId)
      expect(
        await expanded.verifyAccessToken(original.access_token, verifierClient)
      ).toBeNull()
    } finally {
      await expanded.close()
      // Restore the fixture scope policy for the next test, without touching
      // any real resources; provider startup merges the configured catalogue.
      const restore = await McpOAuthProvider.open(
        config,
        dependencies,
        topology
      )
      await restore.close()
    }
  }, 20000)

  it("rejects runtime OAuth query in operator login and malformed interaction redirects", async () => {
    const clients = await pilot()
    const start = new URL(config.issuer + "/oauth2/authorize")
    start.search = new URLSearchParams({
      response_type: "code",
      client_id: clients.hostClient.clientId,
      redirect_uri: host.redirectUris[0]!,
      resource: config.resource,
      scope: scopes.join(" "),
      code_challenge: "a".repeat(43),
      code_challenge_method: "S256",
      state: randomUUID(),
    }).toString()
    const initial = await provider.handle(
      new Request(start.href, { headers: { accept: "text/html" } })
    )
    const target = await redirect(initial.clone())
    const id = target.searchParams.get("gloria_attempt")!
    const request = authorizationRequest(start.searchParams, config.resource)
    const before = await authDb.collection("session").countDocuments()
    await expect(
      Reflect.apply(provider.login, provider, [
        {
          email: ordinary.email,
          password,
          oauth_query: target.search.slice(1),
        },
      ])
    ).rejects.toMatchObject({ statusCode: 400 })
    await expect(
      Reflect.apply(provider.login, provider, [
        { email: ordinary.email, password, unexpected: true },
      ])
    ).rejects.toMatchObject({ statusCode: 400 })
    expect(await authDb.collection("session").countDocuments()).toBe(before)
    const loaded =
      await McpAuthorizationAttemptMongoRepository.getInstance().one({
        attemptId: id,
      })
    expect(loaded?.toPrimitives().status).toBe(McpAttemptStatus.STARTED)
    expect(Object.hasOwn(loaded!.toPrimitives(), "_id")).toBe(false)
    expect(
      await erpDb.collection(McpGrant.collectionName()).countDocuments()
    ).toBe(0)
    const good = await interactionRedirect(initial, config, id, request)
    expect((await redirect(good)).href).toBe(target.href)
    const json = (url: string) => Response.json({ redirect: true, url })
    const tampered = new URL(target)
    tampered.searchParams.set("gloria_attempt", randomUUID())
    const wrongPage = new URL(target)
    wrongPage.pathname = "/untrusted"
    for (const bad of [
      new Response(null, { status: 204 }),
      new Response(null, { status: 302 }),
      new Response("code=synthetic", {
        status: 302,
        headers: { location: target.href },
      }),
      Response.json({ redirect: true, url: target.href, code: "synthetic" }),
      Response.json({ url: target.href }),
      json(target.href + "#code=synthetic"),
      json(wrongPage.href),
      json(tampered.href),
      json(config.loginPage),
    ])
      await expect(
        interactionRedirect(bad, config, id, request)
      ).rejects.toMatchObject({ statusCode: 400 })
    await expect(
      interactionRedirect(json(target.href), config, randomUUID(), request)
    ).rejects.toMatchObject({ statusCode: 400 })
    const sanitized = await interactionRedirect(
      new Response("synthetic-secret", {
        status: 401,
        headers: { location: target.href },
      }),
      config,
      id,
      request
    )
    expect(sanitized.status).toBe(401)
    expect(sanitized.headers.get("location")).toBeNull()
    expect(await sanitized.json()).toEqual({ error: "invalid_request" })
  }, 15000)

  it("preserves exact registered query and native callback through real consent and denial", async () => {
    const registrar = await login(operator.email)
    for (const redirectUri of [
      "https://host.example.test/oauth/callback?channel=a&channel=b&fixed=%20",
      "com.example.synthetic:/oauth/callback?channel=a&channel=b",
    ]) {
      const client = await provider.preregister(registrar, {
        ...host,
        redirectUris: [redirectUri],
        applicationType: redirectUri.startsWith("https:") ? "web" : "native",
      })
      const flow = await openFlow(client, provider, redirectUri)
      const expected = authorizationRequest(
        new URLSearchParams(flow.signed),
        config.resource
      )
      const denyResponse = await submitJson(
        "/oauth2/consent",
        { accept: false, scope: scopes.join(" "), oauth_query: flow.signed },
        flow.cookie
      )
      const denied = await redirect(denyResponse.clone())
      expect(denied.searchParams.get("error")).toBe("access_denied")
      expect(denied.searchParams.getAll("channel")).toEqual(["a", "b"])
      expect(denied.searchParams.get("state")).toBe(flow.state)
      expect(denied.searchParams.get("iss")).toBe(config.issuer)
      const next = await openFlow(client, provider, redirectUri)
      const acceptResponse = await submitJson(
        "/oauth2/consent",
        { accept: true, scope: scopes.join(" "), oauth_query: next.signed },
        next.cookie
      )
      const accepted = await redirect(acceptResponse.clone())
      expect(accepted.searchParams.getAll("channel")).toEqual(["a", "b"])
      const code = accepted.searchParams.get("code")!
      expect(code).toBeTruthy()
      const actual = authorizationRequest(
        new URLSearchParams(next.signed),
        config.resource
      )
      const json = (url: string) => Response.json({ redirect: true, url })
      for (const modify of [
        (url: URL) => url.searchParams.append("channel", "unexpected"),
        (url: URL) => url.searchParams.delete("channel"),
        (url: URL) => url.searchParams.append("extra", "unexpected"),
        (url: URL) => url.searchParams.append("error", "access_denied"),
        (url: URL) => url.searchParams.append("code", "duplicate"),
        (url: URL) => url.searchParams.set("state", "wrong"),
        (url: URL) => (url.hash = "code=unexpected"),
      ]) {
        const bad = new URL(accepted)
        modify(bad)
        await expect(
          callbackRedirect(json(bad.href), actual, config.issuer, true)
        ).rejects.toMatchObject({ statusCode: 400 })
      }
      const otherScheme = accepted.href.replace(/^.+?:/, "com.other.synthetic:")
      await expect(
        callbackRedirect(json(otherScheme), actual, config.issuer, true)
      ).rejects.toMatchObject({ statusCode: 400 })
      const mixed = new URL(denied)
      mixed.searchParams.append("code", "unexpected")
      await expect(
        callbackRedirect(json(mixed.href), expected, config.issuer, false)
      ).rejects.toMatchObject({ statusCode: 400 })
      expect(
        (await exchange(next, code, { redirect_uri: redirectUri })).status
      ).toBe(200)
    }
    for (const field of [
      "code",
      "state",
      "iss",
      "error",
      "error_description",
      "access_token",
    ]) {
      await expect(
        provider.preregister(registrar, {
          ...host,
          redirectUris: [
            "https://host.example.test/oauth/callback?" + field + "=collision",
          ],
        })
      ).rejects.toThrow("Invalid MCP OAuth client registration")
    }
  }, 25000)

  for (const omitResource of [false, true])
    it(`performs real OAuth login, consent, PKCE code, opaque access and refresh with the exact durable grant (${omitResource ? "omitted" : "explicit"} resource)`, async () => {
      const clients = await pilot()
      const flow = await openFlow(
        clients.hostClient,
        provider,
        host.redirectUris[0]!,
        omitResource
      )
      const pending = await erpDb
        .collection(McpAuthorizationAttempt.collectionName())
        .findOne({ attemptId: flow.attemptId })
      expect(pending?.status).toBe(McpAttemptStatus.BOUND)
      const reference = pending?.binding.grantId
      expect(reference).toBeTruthy()
      expect(
        await erpDb
          .collection(McpGrant.collectionName())
          .findOne({ grantId: reference })
      ).toMatchObject({
        status: McpGrantStatus.PENDING,
        userId: ordinary.userId,
        churchId: "church-active",
        clientId: clients.hostClient.clientId,
      })
      const code = await approve(flow)
      expect(
        (
          await erpDb
            .collection(McpAuthorizationAttempt.collectionName())
            .findOne({ attemptId: flow.attemptId })
        )?.status
      ).toBe(McpAttemptStatus.COMPLETED)
      expect(
        (
          await erpDb
            .collection(McpGrant.collectionName())
            .findOne({ grantId: reference })
        )?.status
      ).toBe(McpGrantStatus.ACTIVE)
      const storedCode = await authDb.collection("verification").findOne({})
      expect(storedCode?.identifier).not.toBe(code)
      expect(JSON.parse(storedCode?.value).referenceId).toBe(reference)
      const tokens = await issued(await exchange(flow, code, {}, omitResource))
      const access = await provider.verifyAccessToken(
        tokens.access_token,
        clients.verifierClient
      )
      expect(access).toEqual({
        grantId: reference,
        userId: ordinary.userId,
        churchId: "church-active",
        clientId: clients.hostClient.clientId,
        scopes,
        expiresAt: expect.any(Number),
        resource: config.resource,
      })
      expect(access!.expiresAt).toBeGreaterThan(Date.now() / 1000)
      const rotated = await issued(
        await refresh(clients.hostClient, tokens.refresh_token, omitResource)
      )
      expect(
        (
          await provider.verifyAccessToken(
            rotated.access_token,
            clients.verifierClient
          )
        )?.grantId
      ).toBe(reference)
      expect(
        await authDb
          .collection("mcpRefreshUse")
          .countDocuments({ grantId: reference })
      ).toBe(1)
      expect(
        (
          await authDb
            .collection("mcpRefreshUse")
            .findOne({ grantId: reference })
        )?.tokenHash
      ).not.toBe(tokens.refresh_token)
      expect(
        await authDb
          .collection("oauthRefreshToken")
          .countDocuments({ referenceId: reference })
      ).toBe(2)
    }, 20000)

  it("rejects unsigned/stale/replayed consent and permits only one concurrent claim", async () => {
    const clients = await pilot()
    const flow = await openFlow(clients.hostClient)
    const tampered = new URLSearchParams(flow.signed)
    tampered.set("gloria_attempt", randomUUID())
    expect(
      (
        await submitJson(
          "/oauth2/consent",
          {
            accept: true,
            scope: scopes.join(" "),
            oauth_query: tampered.toString(),
          },
          flow.cookie
        )
      ).status
    ).toBe(400)
    const results = await Promise.all(
      [1, 2].map(() =>
        submitJson(
          "/oauth2/consent",
          { accept: true, scope: scopes.join(" "), oauth_query: flow.signed },
          flow.cookie
        )
      )
    )
    expect(results.filter((response) => response.ok)).toHaveLength(1)
    expect(await authDb.collection("verification").countDocuments()).toBe(1)
    expect(
      (
        await submitJson(
          "/oauth2/consent",
          { accept: true, scope: scopes.join(" "), oauth_query: flow.signed },
          flow.cookie
        )
      ).status
    ).toBe(400)
    expect(await authDb.collection("verification").countDocuments()).toBe(1)
  }, 20000)

  it("cancellation and expiry revoke only the pending generation; reauthorization creates new reference", async () => {
    const clients = await pilot()
    const first = await openFlow(clients.hostClient)
    const cancelled = await submitJson(
      "/oauth2/consent",
      { accept: false, scope: scopes.join(" "), oauth_query: first.signed },
      first.cookie
    )
    expect((await redirect(cancelled)).searchParams.get("error")).toBe(
      "access_denied"
    )
    expect(
      (
        await erpDb
          .collection(McpAuthorizationAttempt.collectionName())
          .findOne({ attemptId: first.attemptId })
      )?.status
    ).toBe(McpAttemptStatus.CANCELLED)
    const old = await erpDb
      .collection(McpGrant.collectionName())
      .findOne({ clientId: clients.hostClient.clientId })
    expect(old?.status).toBe(McpGrantStatus.REVOKED)
    const second = await openFlow(clients.hostClient)
    const secondAttempt = await erpDb
      .collection(McpAuthorizationAttempt.collectionName())
      .findOne({ attemptId: second.attemptId })
    await erpDb
      .collection(McpAuthorizationAttempt.collectionName())
      .updateOne(
        { attemptId: second.attemptId },
        { $set: { expiresAt: new Date(Date.now() - 1000) } }
      )
    expect(
      (
        await submitJson(
          "/oauth2/consent",
          { accept: true, scope: scopes.join(" "), oauth_query: second.signed },
          second.cookie
        )
      ).status
    ).toBe(400)
    const third = await openFlow(clients.hostClient)
    const thirdAttempt = await erpDb
      .collection(McpAuthorizationAttempt.collectionName())
      .findOne({ attemptId: third.attemptId })
    expect(thirdAttempt?.binding.grantId).not.toBe(
      secondAttempt?.binding.grantId
    )
    expect(
      (
        await erpDb
          .collection(McpGrant.collectionName())
          .findOne({ grantId: secondAttempt?.binding.grantId })
      )?.status
    ).toBe(McpGrantStatus.REVOKED)
    expect(await authDb.collection("verification").countDocuments()).toBe(0)
    expect(await approve(third)).toBeTruthy()
  }, 20000)

  it("disconnect and reconsent never revive old access/refresh, preserve another client", async () => {
    const clients = await pilot()
    const registrar = await login(operator.email)
    const other = await provider.preregister(registrar, {
      ...host,
      name: "Another host",
    })
    const old = await openFlow(clients.hostClient)
    const oldTokens = await issued(await exchange(old, await approve(old)))
    const oldAuth = await provider.verifyAccessToken(
      oldTokens.access_token,
      clients.verifierClient
    )
    expect(oldAuth).not.toBeNull()
    const otherFlow = await openFlow(other)
    const otherTokens = await issued(
      await exchange(otherFlow, await approve(otherFlow))
    )
    await provider.disconnect(old.cookie, oldAuth!.grantId)
    expect(
      await provider.verifyAccessToken(
        oldTokens.access_token,
        clients.verifierClient
      )
    ).toBeNull()
    const fresh = await openFlow(clients.hostClient)
    const freshTokens = await issued(
      await exchange(fresh, await approve(fresh))
    )
    const freshAuth = await provider.verifyAccessToken(
      freshTokens.access_token,
      clients.verifierClient
    )
    expect(freshAuth?.grantId).not.toBe(oldAuth!.grantId)
    expect(
      (await refresh(clients.hostClient, oldTokens.refresh_token)).status
    ).toBe(400)
    expect(
      await provider.verifyAccessToken(
        oldTokens.access_token,
        clients.verifierClient
      )
    ).toBeNull()
    expect(
      await provider.verifyAccessToken(
        freshTokens.access_token,
        clients.verifierClient
      )
    ).not.toBeNull()
    expect(
      await provider.verifyAccessToken(
        otherTokens.access_token,
        clients.verifierClient
      )
    ).not.toBeNull()
    expect(
      (await refresh(clients.hostClient, freshTokens.refresh_token)).status
    ).toBe(200)
    expect((await refresh(other, otherTokens.refresh_token)).status).toBe(200)
  }, 20000)

  it("rejects code from a revoked generation and mismatched verifier/client/resource without minting", async () => {
    const clients = await pilot()
    const original = await openFlow(clients.hostClient)
    const oldCode = await approve(original)
    const attempt = await erpDb
      .collection(McpAuthorizationAttempt.collectionName())
      .findOne({ attemptId: original.attemptId })
    await provider.disconnect(original.cookie, attempt?.binding.grantId)
    const fresh = await openFlow(clients.hostClient)
    const code = await approve(fresh)
    expect((await exchange(original, oldCode)).status).toBe(400)
    expect(
      (await exchange(fresh, code, { code_verifier: "wrong" })).status
    ).toBe(400)
    expect(
      (
        await exchange(fresh, code, {
          resource: "https://wrong.example.test/mcp",
        })
      ).status
    ).toBe(400)
    expect(
      (
        await exchange(fresh, code, {
          client_id: clients.verifierClient.clientId,
        })
      ).status
    ).toBe(400)
    expect(await authDb.collection("oauthAccessToken").countDocuments()).toBe(0)
    const tokens = await issued(await exchange(fresh, code))
    expect(
      await provider.verifyAccessToken(
        tokens.access_token,
        clients.verifierClient
      )
    ).not.toBeNull()
  }, 20000)

  it("defaults only absent resources and rejects unknown or unlinked hosts", async () => {
    const clients = await pilot()
    const url = new URL(config.issuer + "/oauth2/authorize")
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: clients.hostClient.clientId,
      redirect_uri: host.redirectUris[0]!,
      scope: scopes.join(" "),
      code_challenge: "a".repeat(43),
      code_challenge_method: "S256",
      state: randomUUID(),
      ui_locales: "en-US",
    }).toString()
    for (const resources of [
      [""],
      ["https://wrong.example.test/mcp"],
      [config.resource, config.resource],
    ]) {
      const bad = new URL(url)
      for (const resource of resources)
        bad.searchParams.append("resource", resource)
      expect((await provider.handle(new Request(bad))).status).toBe(400)
    }
    const unknown = new URL(url)
    unknown.searchParams.set("client_id", randomUUID())
    expect((await provider.handle(new Request(unknown))).status).toBe(400)
    const links = authDb.collection("oauthClientResource")
    const unlinked = await provider.preregister(
      await login(operator.email),
      host
    )
    expect(
      (await links.deleteOne({ clientId: unlinked.clientId })).deletedCount
    ).toBe(1)
    const unlinkedUrl = new URL(url)
    unlinkedUrl.searchParams.set("client_id", unlinked.clientId)
    expect((await provider.handle(new Request(unlinkedUrl))).status).toBe(400)
    const flow = await openFlow(
      clients.hostClient,
      provider,
      host.redirectUris[0]!,
      true
    )
    const code = await approve(flow)
    expect(
      (await links.deleteOne({ clientId: clients.hostClient.clientId }))
        .deletedCount
    ).toBe(1)
    expect((await exchange(flow, code, {}, true)).status).toBe(400)
    expect(await authDb.collection("oauthAccessToken").countDocuments()).toBe(0)
  }, 20000)

  it("does not expose management, direct consent mutation or verifier flows, nor persist malformed authorization", async () => {
    const clients = await pilot()
    const start = new URL(config.issuer + "/oauth2/authorize")
    start.search = new URLSearchParams({
      response_type: "code",
      client_id: clients.hostClient.clientId,
      redirect_uri: host.redirectUris[0]!,
      resource: config.resource,
      scope: scopes.join(" "),
      code_challenge: "a".repeat(43),
      code_challenge_method: "S256",
      state: "test",
    }).toString()
    for (const [key, value] of [
      ["gloria_attempt", "client-controlled"],
      ["client_id", clients.verifierClient.clientId],
      ["redirect_uri", "https://wrong.example.test/callback"],
      ["resource", "https://wrong.example.test/mcp"],
      ["code_challenge_method", "plain"],
    ]) {
      const malformed = new URL(start)
      malformed.searchParams.set(key!, value!)
      expect(
        (await provider.handle(new Request(malformed.toString()))).status
      ).toBe(400)
    }
    expect(
      await erpDb
        .collection(McpAuthorizationAttempt.collectionName())
        .countDocuments()
    ).toBe(0)
    for (const path of [
      "/oauth2/register",
      "/admin/oauth2/create-client",
      "/oauth2/delete-consent",
      "/oauth2/update-consent",
      "/oauth2/continue",
      "/oauth2/introspect",
      "/sign-up/email",
    ]) {
      expect((await submitJson(path, {})).status).toBe(404)
    }
  }, 20000)

  it("rejects token use after tenant change and user disable, without transferring the grant", async () => {
    const clients = await pilot()
    const flow = await openFlow(clients.hostClient)
    const tokens = await issued(await exchange(flow, await approve(flow)))
    const users = erpDb.collection(User.collectionName())
    await users.updateOne(
      { userId: ordinary.userId },
      { $set: { churchId: "church-other" } }
    )
    try {
      expect(
        await provider.verifyAccessToken(
          tokens.access_token,
          clients.verifierClient
        )
      ).toBeNull()
      expect(
        (await refresh(clients.hostClient, tokens.refresh_token)).status
      ).toBe(400)
    } finally {
      await users.updateOne(
        { userId: ordinary.userId },
        { $set: { churchId: "church-active", isActive: false } }
      )
    }
    try {
      expect(
        await provider.verifyAccessToken(
          tokens.access_token,
          clients.verifierClient
        )
      ).toBeNull()
    } finally {
      await users.updateOne(
        { userId: ordinary.userId },
        { $set: { isActive: true } }
      )
    }
  }, 20000)

  it("admits concurrent refresh at most once and does not let old replay invalidate replacement grant", async () => {
    const clients = await pilot()
    const first = await openFlow(clients.hostClient)
    const firstTokens = await issued(
      await exchange(first, await approve(first))
    )
    const firstAuth = await provider.verifyAccessToken(
      firstTokens.access_token,
      clients.verifierClient
    )
    const results = await Promise.all([
      refresh(clients.hostClient, firstTokens.refresh_token),
      refresh(clients.hostClient, firstTokens.refresh_token),
    ])
    expect(
      results.filter((response) => response.ok).length
    ).toBeLessThanOrEqual(1)
    expect(
      await authDb
        .collection("mcpRefreshUse")
        .countDocuments({ grantId: firstAuth!.grantId })
    ).toBe(1)
    await provider.disconnect(first.cookie, firstAuth!.grantId)
    const second = await openFlow(clients.hostClient)
    const secondTokens = await issued(
      await exchange(second, await approve(second))
    )
    expect(
      (await refresh(clients.hostClient, firstTokens.refresh_token)).status
    ).toBe(400)
    expect(
      await provider.verifyAccessToken(
        secondTokens.access_token,
        clients.verifierClient
      )
    ).not.toBeNull()
    expect(
      (await refresh(clients.hostClient, secondTokens.refresh_token)).status
    ).toBe(200)
  }, 20000)
  it("withholds the code when completion commits but result is uncertain, revokes that exact grant and rejects replay", async () => {
    const clients = await pilot()
    const real = McpAuthorizationAttemptMongoRepository.getInstance()
    const uncertain = new McpAuthorizationLifecycle(
      {
        start: real.start.bind(real),
        one: real.one.bind(real),
        list: real.list.bind(real),
        bind: real.bind.bind(real),
        claim: real.claim.bind(real),
        cancel: real.cancel.bind(real),
        complete: async (attempt, grant) => {
          await real.complete(attempt, grant)
          throw new Error("Synthetic unknown commit result after real commit")
        },
      },
      McpGrantMongoRepository.getInstance(),
      dependencies.identity
    )
    const instance = await McpOAuthProvider.open(
      config,
      {
        ...dependencies,
        lifecycle: uncertain,
      },
      topology
    )
    try {
      const flow = await openFlow(clients.hostClient, instance)
      const response = await submitJson(
        "/oauth2/consent",
        { accept: true, scope: scopes.join(" "), oauth_query: flow.signed },
        flow.cookie,
        instance
      )
      expect(response.status).toBe(503)
      expect(((await response.json()) as { error: string }).error).toBe(
        "temporarily_unavailable"
      )
      const attempt = await erpDb
        .collection(McpAuthorizationAttempt.collectionName())
        .findOne({ attemptId: flow.attemptId })
      expect(attempt?.status).toBe(McpAttemptStatus.COMPLETED)
      expect(
        (
          await erpDb
            .collection(McpGrant.collectionName())
            .findOne({ grantId: attempt?.binding.grantId })
        )?.status
      ).toBe(McpGrantStatus.REVOKED)
      expect(
        (
          await submitJson(
            "/oauth2/consent",
            { accept: true, scope: scopes.join(" "), oauth_query: flow.signed },
            flow.cookie,
            instance
          )
        ).status
      ).toBe(400)
      expect(await authDb.collection("verification").countDocuments()).toBe(1)
      expect(await authDb.collection("oauthAccessToken").countDocuments()).toBe(
        0
      )
      const next = await openFlow(clients.hostClient)
      expect(await approve(next)).toBeTruthy()
    } finally {
      await instance.close()
    }
  }, 20000)

  it("does not deliver in-flight refresh after disconnect/reconsent and does not affect replacement credentials", async () => {
    const clients = await pilot()
    const first = await openFlow(clients.hostClient)
    const original = await issued(await exchange(first, await approve(first)))
    const firstAuth = await provider.verifyAccessToken(
      original.access_token,
      clients.verifierClient
    )
    expect(firstAuth).not.toBeNull()
    const originalCheck = dependencies.lifecycle.requireActive.bind(
      dependencies.lifecycle
    )
    let checks = 0
    let entered!: () => void
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      entered = resolve
    })
    const paused = new Promise<void>((resolve) => {
      release = resolve
    })
    // A real provider request, with a deterministic scheduling seam after
    // the final pre-issuance grant read and after refresh admission CAS.
    dependencies.lifecycle.requireActive = async (...args) => {
      const result = await originalCheck(...args)
      if (args[0] === firstAuth!.grantId && ++checks === 2) {
        entered()
        await paused
      }
      return result
    }
    const oldRefresh = refresh(clients.hostClient, original.refresh_token)
    try {
      await gate
      expect(
        await authDb
          .collection("mcpRefreshUse")
          .countDocuments({ grantId: firstAuth!.grantId })
      ).toBe(1)
      await provider.disconnect(first.cookie, firstAuth!.grantId)
      const replacement = await openFlow(clients.hostClient)
      const newTokens = await issued(
        await exchange(replacement, await approve(replacement))
      )
      release()
      expect((await oldRefresh).status).not.toBe(200)
      expect(
        await provider.verifyAccessToken(
          newTokens.access_token,
          clients.verifierClient
        )
      ).not.toBeNull()
      expect(
        (await refresh(clients.hostClient, newTokens.refresh_token)).status
      ).toBe(200)
    } finally {
      release()
      dependencies.lifecycle.requireActive = originalCheck
      await oldRefresh.catch(() => {})
    }
  }, 25000)

  it("requires new consent, narrows explicitly accepted scopes and rejects wrong audience", async () => {
    const clients = await pilot()
    const flow = await openFlow(clients.hostClient)
    const rejected = await submitJson(
      "/oauth2/consent",
      { accept: true, scope: "not-consented", oauth_query: flow.signed },
      flow.cookie
    )
    expect(rejected.status).toBe(400)
    const response = await submitJson(
      "/oauth2/consent",
      { accept: true, scope: "context:read", oauth_query: flow.signed },
      flow.cookie
    )
    const code = (await redirect(response)).searchParams.get("code")
    expect(code).toBeTruthy()
    const token = await exchange(flow, code!)
    expect(token.status).toBe(200)
    const payload = (await token.json()) as {
      access_token: string
      refresh_token?: string
      scope: string
    }
    expect(payload.scope).toBe("context:read")
    expect(payload.refresh_token).toBeUndefined()
    const verified = await provider.verifyAccessToken(
      payload.access_token,
      clients.verifierClient
    )
    expect(verified?.scopes).toEqual(["context:read"])
    // A fresh authorization while the grant is active cannot reuse consent or
    // allocate a new generation, even with an existing signed session.
    const url = new URL(config.issuer + "/oauth2/authorize")
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: clients.hostClient.clientId,
      redirect_uri: host.redirectUris[0]!,
      scope: scopes.join(" "),
      resource: config.resource,
      code_challenge: flow.challenge,
      code_challenge_method: "S256",
      state: randomUUID(),
    }).toString()
    const attempted = await provider.handle(
      new Request(url.toString(), { headers: flow.cookie })
    )
    expect((await attempted.clone().text()).includes("access_token")).toBe(
      false
    )
    expect(
      await erpDb.collection(McpGrant.collectionName()).countDocuments()
    ).toBe(1)
    expect(await authDb.collection("verification").countDocuments()).toBe(0)
    await authDb
      .collection("oauthAccessToken")
      .updateOne(
        { referenceId: verified?.grantId },
        { $set: { resources: ["https://wrong.example.test/mcp"] } }
      )
    expect(
      await provider.verifyAccessToken(
        payload.access_token,
        clients.verifierClient
      )
    ).toBeNull()
  }, 20000)
})
