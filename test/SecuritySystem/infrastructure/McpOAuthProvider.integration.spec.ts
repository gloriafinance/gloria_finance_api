import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test"
import { randomUUID, randomBytes } from "node:crypto"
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
import { ChurchMongoRepository } from "@/Church/infrastructure/persistence/ChurchMongoRepository"
import { MakeLogin } from "@/SecuritySystem/applications/MakeLogin"
import { PasswordAdapter } from "@/SecuritySystem/infrastructure/adapters/Password.adapter"
import { ResolveMcpIdentity } from "@/SecuritySystem/applications/mcp/ResolveMcpIdentity"
import { AuthenticateMcpUser } from "@/SecuritySystem/applications/mcp/AuthenticateMcpUser"
import { McpOAuthProvider } from "@/SecuritySystem/infrastructure/oauth/McpOAuthProvider"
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
  let dependencies: {
    authentication: AuthenticateMcpUser
    identity: ResolveMcpIdentity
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
    provider = await McpOAuthProvider.open(config, dependencies)
  }, 15000)

  beforeEach(async () => {
    for (const collection of [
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
        dependencies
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
          dependencies
        )
      ).rejects.toThrow()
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
      await expect(McpOAuthProvider.open(config, dependencies)).rejects.toThrow(
        "MCP OAuth provider initialization failed"
      )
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
        dependencies
      )
    ).rejects.toThrow("Invalid MCP OAuth configuration")
    await expect(
      McpOAuthProvider.open({ ...config, issuer: "not-a-url" }, dependencies)
    ).rejects.toThrow("Invalid MCP OAuth configuration")
    const noPasswordAuthority = new AuthenticateMcpUser(
      {
        execute: async () => {
          throw new Error("synthetic-internal-secret-never-return")
        },
      },
      dependencies.identity
    )
    const isolated = await McpOAuthProvider.open(config, {
      ...dependencies,
      authentication: noPasswordAuthority,
    })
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
})
