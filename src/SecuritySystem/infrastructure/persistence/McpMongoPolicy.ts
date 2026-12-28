import { MongoClientFactory } from "@abejarano/ts-mongodb-criteria"
import type { MongoClient } from "mongodb"

export type McpMongoTopology = {
  database: string
  replicaSet: string
  members: string[]
}

// Inspect the connection actually used by the repositories, not URI text.
export async function readMcpMongoTopology(
  client: MongoClient
): Promise<McpMongoTopology> {
  const database = client.db().databaseName
  const hello = await client
    .db()
    .admin()
    .command({ hello: 1 }, { readPreference: "primary", timeoutMS: 5000 })
  if (
    client.options.directConnection ||
    client.options.loadBalanced ||
    !database ||
    ["admin", "config", "local", "test"].includes(database) ||
    database.endsWith("_mcp_oauth") ||
    typeof hello.setName !== "string" ||
    !hello.setName ||
    hello.isWritablePrimary !== true ||
    typeof hello.logicalSessionTimeoutMinutes !== "number" ||
    hello.logicalSessionTimeoutMinutes <= 0 ||
    !Array.isArray(hello.hosts) ||
    !hello.hosts.length ||
    (hello.passives !== undefined && !Array.isArray(hello.passives)) ||
    (hello.arbiters !== undefined && !Array.isArray(hello.arbiters))
  ) {
    throw new Error(
      "MCP requires a writable MongoDB replica set and explicit ERP database"
    )
  }
  const members = [
    ...hello.hosts,
    ...(hello.passives ?? []),
    ...(hello.arbiters ?? []),
  ]
  if (
    !members.every((member) => typeof member === "string" && member.length > 0)
  ) {
    throw new Error("MCP MongoDB replica set membership unavailable")
  }
  return {
    database,
    replicaSet: hello.setName,
    members: [...new Set<string>(members)].sort(),
  }
}

export function assertMcpMongoTopology(
  actual: McpMongoTopology,
  expected: McpMongoTopology
): void {
  if (
    actual.database !== expected.database ||
    actual.replicaSet !== expected.replicaSet ||
    actual.members.length !== expected.members.length ||
    !actual.members.every((member, index) => member === expected.members[index])
  ) {
    throw new Error("MCP OAuth and ERP MongoDB topology mismatch")
  }
}

function bounded(value: number | undefined, maximum: number): boolean {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= maximum
  )
}

export class McpMongoPolicy {
  private constructor(
    private readonly client: MongoClient,
    readonly topology: McpMongoTopology
  ) {}

  static async open(): Promise<McpMongoPolicy> {
    try {
      const client = await MongoClientFactory.createClient()
      if (
        client.readPreference.mode !== "primary" ||
        client.readConcern?.level !== "majority" ||
        client.writeConcern?.w !== "majority" ||
        client.writeConcern.journal !== true ||
        !bounded(client.writeConcern.wtimeoutMS, 5000) ||
        !bounded(client.timeoutMS, 10000)
      ) {
        throw new Error("MCP ERP read/write policy not configured")
      }
      return new McpMongoPolicy(client, await readMcpMongoTopology(client))
    } catch {
      // Never include the URI/credentials or raw driver diagnostics.
      throw new Error("MCP ERP MongoDB policy unavailable")
    }
  }

  async assertCurrent(): Promise<void> {
    try {
      if ((await MongoClientFactory.createClient()) === this.client) return
    } catch {
      // No usable validated client.
    }
    throw new Error("MCP ERP MongoDB client replaced or unavailable")
  }
}
