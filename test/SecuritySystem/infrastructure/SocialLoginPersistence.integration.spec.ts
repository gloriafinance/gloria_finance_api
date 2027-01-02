import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test"
import { randomUUID } from "node:crypto"
import { MongoClient, ObjectId, type Collection, type CommandStartedEvent } from "mongodb"
import { MakeSocialLogin } from "@/SecuritySystem/applications/MakeSocialLogin"
import { InvalidSocialToken } from "@/SecuritySystem/domain"
import { User, type UserPrimitives } from "@/SecuritySystem/domain/User"
import { UserMongoRepository } from "@/SecuritySystem/infrastructure/persistence/UserMongoRepository"

const uri = process.env.MONGO_TEST_URI
const suite = uri ? describe : describe.skip

suite("Social login persistence (real isolated Mongo)", () => {
  let client: MongoClient
  let users: Collection<UserPrimitives>
  const dbName = "gloria_social_login_test_" + randomUUID().replaceAll("-", "")

  beforeAll(async () => {
    const parsed = new URL(uri!)
    if (parsed.protocol !== "mongodb:" || !["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)) {
      throw new Error("Social login test requires a local Mongo instance")
    }
    client = await new MongoClient(uri!, { monitorCommands: true }).connect()
    users = client.db(dbName).collection(User.collectionName())
  })

  afterAll(async () => {
    if (client) {
      try {
        await client.db(dbName).dropDatabase()
      } finally {
        await client.close()
      }
    }
  })

  for (const mutation of ["disable", "email", "delete", "replace", "profile"] as const) {
    it(`preserves the concurrent ${mutation} operation`, async () => {
      const id = new ObjectId()
      const email = id.toString() + "@example.test"
      const fixture = User.fromPrimitives({
        userId: "social-race-" + id.toString(),
        email,
        churchId: "synthetic-church",
        name: "Before",
        password: "old-hash",
        isActive: true,
        createdAt: new Date(),
      }).toPrimitives()
      await users.insertOne({ _id: id, ...fixture })

      const repository = new UserMongoRepository()
      const collection = spyOn(
        repository as unknown as { collection: () => Promise<unknown> },
        "collection"
      ).mockResolvedValue(users)
      const originalOne = repository.one.bind(repository)
      const one = spyOn(repository, "one").mockImplementation(async (filter, options) => {
        const snapshot = await originalOne(filter, options)
        expect(snapshot?.getId()).toBe(id.toString())
        if (mutation === "disable") {
          await users.updateOne({ _id: id }, { $set: { isActive: false } })
        } else if (mutation === "email") {
          await users.updateOne({ _id: id }, { $set: { email: "changed-" + email } })
        } else if (mutation === "profile") {
          await users.updateOne(
            { _id: id },
            { $set: { password: "new-hash", name: "After", isSuperUser: true } }
          )
        } else {
          await users.deleteOne({ _id: id })
          if (mutation === "replace")
            await users.insertOne({ ...fixture, _id: new ObjectId() })
        }
        return snapshot
      })

      const commands: CommandStartedEvent[] = []
      const capture = (event: CommandStartedEvent) => {
        if (event.commandName === "findAndModify" &&
            event.command.findAndModify === User.collectionName())
          commands.push(event)
      }
      client.on("commandStarted", capture)
      try {
        const login = new MakeSocialLogin(repository, {
          verifyIdToken: async () => ({ email }),
        }).execute("synthetic-token")
        if (mutation === "profile") {
          expect((await login).toPrimitives()).toMatchObject({
            password: "new-hash",
            name: "After",
            isSuperUser: true,
            lastLogin: expect.any(Date),
          })
        } else {
          await expect(login).rejects.toBeInstanceOf(InvalidSocialToken)
        }
        expect(commands).toHaveLength(1)
        expect(commands[0]?.command.query).toEqual({
          _id: id,
          userId: fixture.userId,
          email,
          isActive: true,
        })
        expect(commands[0]?.command.update).toEqual({
          $set: { lastLogin: expect.any(Date) },
        })
        expect(commands[0]?.command.upsert).toBe(false)
        expect(commands[0]?.command.writeConcern).toMatchObject({
          w: "majority",
          j: true,
          wtimeout: 5000,
        })
        const persisted = await users.findOne({ userId: fixture.userId })
        if (mutation === "delete") {
          expect(persisted).toBeNull()
        } else if (mutation === "profile") {
          expect(persisted).toMatchObject({
            password: "new-hash",
            name: "After",
            isSuperUser: true,
            lastLogin: expect.any(Date),
          })
        } else {
          expect(persisted?.lastLogin == null).toBe(true)
          if (mutation === "disable") expect(persisted?.isActive).toBe(false)
          if (mutation === "email") expect(persisted?.email).toBe("changed-" + email)
          if (mutation === "replace") expect(persisted?._id.equals(id)).toBe(false)
        }
      } finally {
        client.off("commandStarted", capture)
        one.mockRestore()
        collection.mockRestore()
      }
    })
  }
})
