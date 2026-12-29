import { describe, expect, it, mock, spyOn } from "bun:test"
import type { Filter, UpdateFilter } from "mongodb"
import { MongoClientFactory } from "@abejarano/ts-mongodb-criteria"
import {
  McpGrant,
  McpGrantStatus,
  type McpGrantPrimitives,
} from "@/SecuritySystem/domain/McpGrant"
import { McpGrantMongoRepository } from "@/SecuritySystem/infrastructure/persistence/McpGrantMongoRepository"

const binding = {
  userId: "synthetic-user",
  churchId: "synthetic-church",
  clientId: "synthetic-client",
}
const scopes = ["context:read", "mcp:income:record"]
const repo = McpGrantMongoRepository.getInstance()

describe("MCP reconsent persistence contract (synthetic transaction adapter)", () => {
  it("replaces only the exact ACTIVE generation and restores it if the pending CAS fails", async () => {
    const previous = McpGrant.create(binding, [scopes[0]!])
    previous.activate([scopes[0]!])
    const pending = McpGrant.create(binding, scopes)
    const other = McpGrant.create(
      { ...binding, clientId: "other-client" },
      scopes
    )
    other.activate(scopes)
    let rows = [
      previous.toPrimitives(),
      pending.toPrimitives(),
      other.toPrimitives(),
    ]
    const updateOne = mock(
      async (
        filter: Filter<McpGrantPrimitives>,
        update: UpdateFilter<McpGrantPrimitives>,
        _options: unknown
      ) => {
        const found = rows.find((row) =>
          Object.entries(filter).every(([k, v]) => {
            if (k === "scopes" && v && typeof v === "object" && "$all" in v)
              return (v.$all as string[]).every((scope) =>
                row.scopes.includes(scope)
              )
            return row[k as keyof McpGrantPrimitives] === v
          })
        )
        if (!found) return { modifiedCount: 0 }
        Object.assign(found, update.$set)
        return { modifiedCount: 1 }
      }
    )
    const session = {
      withTransaction: mock(
        async (work: () => Promise<void>, _options: unknown) => {
          const snapshot = structuredClone(rows)
          try {
            await work()
          } catch (error) {
            rows = snapshot
            throw error
          }
        }
      ),
      endSession: async () => {},
    }
    const client = spyOn(MongoClientFactory, "createClient").mockResolvedValue({
      startSession: () => session,
    } as never)
    const collection = spyOn(
      repo as unknown as { collection: () => Promise<unknown> },
      "collection"
    ).mockResolvedValue({ updateOne })
    try {
      const initial = structuredClone(rows)
      const forged = McpGrant.fromPrimitives({
        ...pending.toPrimitives(),
        status: McpGrantStatus.ACTIVE,
        scopes: ["unapproved"],
      })
      expect(await repo.activate(forged)).toBe(false)
      expect(session.withTransaction).toHaveBeenCalledWith(
        expect.any(Function),
        {
          readPreference: "primary",
          readConcern: { level: "snapshot" },
          writeConcern: { w: "majority", journal: true, wtimeoutMS: 5000 },
          timeoutMS: 5000,
        }
      )
      expect(rows).toEqual(initial)
      expect(updateOne.mock.calls[0]?.[0]).toEqual({
        ...binding,
        status: McpGrantStatus.ACTIVE,
      })
      expect(updateOne.mock.calls[0]?.[2]).toEqual({ session })
      expect(updateOne.mock.calls[1]?.[2]).toEqual({ session })
      pending.activate(scopes)
      expect(await repo.activate(pending)).toBe(true)
      expect(
        rows.find((r) => r.grantId === previous.toPrimitives().grantId)?.status
      ).toBe(McpGrantStatus.REVOKED)
      expect(
        rows.find((r) => r.grantId === pending.toPrimitives().grantId)?.status
      ).toBe(McpGrantStatus.ACTIVE)
      expect(
        rows.find((r) => r.grantId === other.toPrimitives().grantId)?.status
      ).toBe(McpGrantStatus.ACTIVE)
      // A stale activation of the same grant must not revoke itself.
      expect(await repo.activate(pending)).toBe(false)
      expect(
        rows.find((r) => r.grantId === pending.toPrimitives().grantId)?.status
      ).toBe(McpGrantStatus.ACTIVE)
    } finally {
      collection.mockRestore()
      client.mockRestore()
    }
  })
})

describe("MCP live binding migration ordering", () => {
  const migration = require("../../../migrations/20261229163000-split-mcp-grant-live-binding-index.js")
  const old = "idx_mcp_grant_live_binding_unique"
  const next = "idx_mcp_grant_live_binding_status_unique"
  it("builds the new unique index before dropping the previous one; failure never drops protection", async () => {
    const names = new Set([old])
    const events: string[] = []
    let fail = false
    const collection = {
      createIndex: async (_keys: unknown, options: { name: string }) => {
        events.push("create:" + options.name)
        if (fail) throw new Error("duplicate")
        names.add(options.name)
      },
      listIndexes: () => ({
        toArray: async () => [...names].map((name) => ({ name })),
      }),
      dropIndex: async (name: string) => {
        events.push("drop:" + name)
        names.delete(name)
      },
    }
    const db = {
      collection: () => collection,
      listCollections: () => ({ hasNext: async () => true }),
    }
    fail = true
    await expect(migration.up(db)).rejects.toThrow("duplicate")
    expect([...names]).toEqual([old])
    fail = false
    await migration.up(db)
    expect(events).toEqual(["create:" + next, "create:" + next, "drop:" + old])
    expect([...names]).toEqual([next])
    fail = true
    await expect(migration.down(db)).rejects.toThrow("duplicate")
    expect([...names]).toEqual([next])
    fail = false
    await migration.down(db)
    expect([...names]).toEqual([old])
  })
})
