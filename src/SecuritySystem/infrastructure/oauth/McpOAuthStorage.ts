import { mongodbAdapter } from "@better-auth/mongo-adapter"
import { MongoClient, type Db, type IndexSpecification } from "mongodb"
import {
  assertMcpMongoTopology,
  readMcpMongoTopology,
  type McpMongoTopology,
} from "../persistence/McpMongoPolicy"
// The package publishes an official CommonJS entry; its ESM wrapper in
// v7.0.2 resolves undefined exports under Bun 1.5. Use the CJS entry only.
const { ConnectionString } =
  require("mongodb-connection-string-url") as typeof import("mongodb-connection-string-url")

type ProviderIndex = {
  key: IndexSpecification
  name: string
  unique: boolean
  expireAfterSeconds?: number
}

// Better Auth 1.7.32 model names are preserved in the dedicated database.
// Explicitly create/verify SDK indexes before starting auth: its field-index
// creation is asynchronous and may log a failure without rejecting requests.
const index = (
  table: string,
  field: string,
  unique = false
): ProviderIndex => ({
  key: { [field]: 1 },
  name: `${table}_${field}_${unique ? "uidx" : "idx"}`,
  unique,
})
const PROVIDER_INDEXES: Record<string, ProviderIndex[]> = {
  user: [index("user", "email", true)],
  session: [index("session", "token", true), index("session", "userId")],
  account: [index("account", "userId")],
  verification: [index("verification", "identifier")],
  oauthClient: [
    index("oauthClient", "clientId", true),
    index("oauthClient", "userId"),
  ],
  oauthResource: [index("oauthResource", "identifier", true)],
  oauthClientResource: [
    index("oauthClientResource", "clientId"),
    index("oauthClientResource", "resourceId"),
    {
      key: { clientId: 1, resourceId: 1 },
      name: "oauthClientResource_clientId_resourceId_uidx",
      unique: true,
    },
  ],
  oauthRefreshToken: [
    index("oauthRefreshToken", "token", true),
    index("oauthRefreshToken", "clientId"),
    index("oauthRefreshToken", "sessionId"),
    index("oauthRefreshToken", "userId"),
    index("oauthRefreshToken", "authorizationCodeId"),
  ],
  oauthAccessToken: [
    index("oauthAccessToken", "token", true),
    index("oauthAccessToken", "clientId"),
    index("oauthAccessToken", "sessionId"),
    index("oauthAccessToken", "userId"),
    index("oauthAccessToken", "authorizationCodeId"),
    index("oauthAccessToken", "refreshId"),
  ],
  mcpRefreshUse: [
    index("mcpRefreshUse", "tokenHash", true),
    {
      key: { expiresAt: 1 },
      name: "idx_mcp_refresh_use_ttl",
      unique: false,
      expireAfterSeconds: 0,
    },
  ],
  oauthConsent: [
    index("oauthConsent", "clientId"),
    index("oauthConsent", "userId"),
  ],
}

class McpOAuthStorageError extends Error {}

export class McpOAuthStorage {
  private constructor(
    private readonly client: MongoClient,
    private readonly db: Db
  ) {}

  static async open(
    mongoUri: string,
    expectedTopology: McpMongoTopology
  ): Promise<McpOAuthStorage> {
    // A single owned client for the AS, not a new client per request.
    // Inherit no potentially weaker read/write concerns from the ERP URI.
    let client: MongoClient | undefined
    try {
      // The driver's own parser handles SRV and multi-host MongoDB URIs.
      // Reject the implicit default database ('test') before connecting.
      const pathname = new ConnectionString(mongoUri).pathname
      if (!pathname || pathname === "/") {
        throw new McpOAuthStorageError(
          "MCP OAuth requires an explicit ERP database in the MongoDB URI"
        )
      }
      const configuredDatabase = decodeURIComponent(pathname.slice(1))
      client = new MongoClient(mongoUri, {
        readPreference: "primary",
        readConcern: { level: "majority" },
        writeConcern: { w: "majority", journal: true, wtimeoutMS: 5000 },
        serverSelectionTimeoutMS: 5000,
        connectTimeoutMS: 5000,
        timeoutMS: 10000,
      })
      const base = client.db().databaseName
      if (
        !base ||
        base !== configuredDatabase ||
        base.endsWith("_mcp_oauth") ||
        ["admin", "config", "local"].includes(base)
      ) {
        throw new McpOAuthStorageError(
          "Invalid ERP database name for MCP OAuth storage"
        )
      }
      await client.connect()
      const db = client.db(`${base}_mcp_oauth`)
      try {
        assertMcpMongoTopology(
          await readMcpMongoTopology(client),
          expectedTopology
        )
      } catch {
        throw new McpOAuthStorageError(
          "MCP OAuth and ERP MongoDB topology mismatch"
        )
      }
      await this.prepareIndexes(db)
      return new McpOAuthStorage(client, db)
    } catch (error) {
      await client?.close()
      if (error instanceof McpOAuthStorageError) throw error
      throw new McpOAuthStorageError(
        "MCP OAuth MongoDB initialization unavailable"
      )
    }
  }

  private static async prepareIndexes(db: Db): Promise<void> {
    for (const [table, definitions] of Object.entries(PROVIDER_INDEXES)) {
      const collection = db.collection(table)
      for (const definition of definitions) {
        try {
          await collection.createIndex(definition.key, {
            name: definition.name,
            unique: definition.unique,
            ...(definition.expireAfterSeconds === undefined
              ? {}
              : { expireAfterSeconds: definition.expireAfterSeconds }),
          })
        } catch {
          throw new McpOAuthStorageError(
            `MCP OAuth index initialization failed: ${table}.${definition.name}`
          )
        }
      }
      const actual = await collection.listIndexes().toArray()
      for (const definition of definitions) {
        const found = actual.find((entry) => entry.name === definition.name)
        if (
          !found ||
          JSON.stringify(found.key) !== JSON.stringify(definition.key) ||
          Boolean(found.unique) !== definition.unique ||
          found.partialFilterExpression ||
          found.sparse ||
          found.expireAfterSeconds !== definition.expireAfterSeconds ||
          found.collation !== undefined
        ) {
          throw new McpOAuthStorageError(
            `Incompatible MCP OAuth index: ${table}.${definition.name}`
          )
        }
      }
    }
  }

  adapter(): ReturnType<typeof mongodbAdapter> {
    return mongodbAdapter(this.db, {
      client: this.client,
      transaction: true,
      debugLogs: false,
    })
  }

  async close(): Promise<void> {
    await this.client.close()
  }
}
