import { describe, expect, it, mock, spyOn } from "bun:test"
import { ObjectId } from "mongodb"
import { MakeSocialLogin } from "@/SecuritySystem/applications/MakeSocialLogin"
import { InvalidSocialToken, UserDisabled, UserNotFound } from "@/SecuritySystem/domain"
import { User, type UserPrimitives } from "@/SecuritySystem/domain/User"
import { UserMongoRepository } from "@/SecuritySystem/infrastructure/persistence/UserMongoRepository"

const email = "social@example.test"
const fixture = {
  _id: new ObjectId(),
  ...User.fromPrimitives({
    userId: "synthetic-social-user",
    churchId: "synthetic-church",
    email,
    name: "Before",
    password: "old-hash",
    isActive: true,
    isSuperUser: false,
    createdAt: new Date(),
  }).toPrimitives(),
}
type Row = UserPrimitives & { _id: ObjectId }
type Filter = Pick<Row, "_id" | "userId" | "email" | "isActive">
type Update = { $set: { lastLogin: Date } }
type Options = {
  returnDocument: "after"
  upsert: boolean
  writeConcern: { w: string; journal: boolean; wtimeoutMS: number }
}

// Pause the real login use case after its initial read, while a separate
// synthetic writer changes the stored document. The real repository's Mongo
// command is exercised against a driver-shaped fixture at the IO boundary.
async function atLoginRace(
  mutate: (row: Row) => Row | null,
  verify: (login: Promise<User>, state: () => Row | null) => Promise<void>
) {
  const repository = new UserMongoRepository()
  let row: Row | null = { ...fixture }
  let release!: () => void
  let read!: () => void
  const readCompleted = new Promise<void>((resolve) => (read = resolve))
  const continueLogin = new Promise<void>((resolve) => (release = resolve))
  const one = spyOn(repository, "one").mockImplementation(async (filter) => {
    expect(filter).toEqual({ email })
    if (!row) return null
    const snapshot = User.fromPrimitives(row)
    snapshot.assignId(row._id.toString())
    read()
    await continueLogin
    return snapshot
  })
  const findOneAndUpdate = mock(
    async (filter: Filter, update: Update, options: Options) => {
      expect(filter).toEqual({
        _id: fixture._id,
        userId: fixture.userId,
        email,
        isActive: true,
      })
      expect(update).toEqual({ $set: { lastLogin: expect.any(Date) } })
      expect(options).toEqual({
        returnDocument: "after",
        upsert: false,
        writeConcern: { w: "majority", journal: true, wtimeoutMS: 5000 },
      })
      if (
        !row ||
        !row._id.equals(filter._id) ||
        row.userId !== filter.userId ||
        row.email !== filter.email ||
        row.isActive !== filter.isActive
      )
        return null
      row = { ...row, ...update.$set }
      return row
    }
  )
  const collection = spyOn(
    repository as unknown as { collection: () => Promise<unknown> },
    "collection"
  ).mockResolvedValue({ findOneAndUpdate })
  const upsert = spyOn(repository, "upsert").mockImplementation(async () => {
    throw new Error("Login must not upsert a user")
  })

  try {
    const token = { verifyIdToken: async () => ({ email }) }
    const login = new MakeSocialLogin(repository, token).execute("synthetic-id-token")
    await readCompleted
    row = mutate(row!)
    release()
    await verify(login, () => row)
    expect(findOneAndUpdate).toHaveBeenCalledTimes(1)
    expect(upsert).not.toHaveBeenCalled()
  } finally {
    release()
    one.mockRestore()
    collection.mockRestore()
    upsert.mockRestore()
  }
}

describe("Social login atomic persistence (synthetic driver fixture)", () => {
  it("returns the fresh profile and preserves concurrent password and profile edits", async () => {
    const changed = {
      password: "new-hash",
      name: "After",
      memberId: "member-new",
      isSuperUser: true,
    }
    await atLoginRace(
      (row) => ({ ...row, ...changed }),
      async (login, state) => {
        const user = await login
        expect(user.getId()).toBe(fixture._id.toString())
        expect(user.toPrimitives()).toMatchObject({
          ...changed,
          lastLogin: expect.any(Date),
        })
        expect(state()).toMatchObject({
          ...changed,
          lastLogin: expect.any(Date),
        })
      }
    )
  })

  for (const [label, mutation] of [
    ["disabled", (row: Row) => ({ ...row, isActive: false })],
    ["email changed", (row: Row) => ({ ...row, email: "other@example.test" })],
    ["deleted", (_row: Row) => null],
    ["replaced", (row: Row) => ({ ...row, _id: new ObjectId() })],
    ["userId changed", (row: Row) => ({ ...row, userId: "replacement-user" })],
  ] as const) {
    it(`fails closed after the authenticated identity is ${label}`, async () => {
      let after: Row | null = null
      await atLoginRace(
        (row) => (after = mutation(row)),
        async (login, state) => {
          await expect(login).rejects.toBeInstanceOf(InvalidSocialToken)
          expect(state()).toEqual(after)
        }
      )
    })
  }

  it("retains existing errors before attempting the login write", async () => {
    const repository = new UserMongoRepository()
    const one = spyOn(repository, "one").mockResolvedValue(null)
    const persist = spyOn(repository, "recordSuccessfulSocialLogin")
    const login = new MakeSocialLogin(repository, {
      verifyIdToken: async () => ({ email }),
    })
    try {
      await expect(login.execute("unknown")).rejects.toBeInstanceOf(UserNotFound)
      one.mockResolvedValue(User.fromPrimitives({ ...fixture, isActive: false }))
      await expect(login.execute("disabled")).rejects.toBeInstanceOf(UserDisabled)
      one.mockResolvedValue(User.fromPrimitives(fixture))
      await expect(login.execute("no-record-id")).rejects.toBeInstanceOf(InvalidSocialToken)
      const badToken = new MakeSocialLogin(repository, {
        verifyIdToken: async () => {
          throw new Error("synthetic verification failure")
        },
      })
      await expect(badToken.execute("invalid")).rejects.toBeInstanceOf(InvalidSocialToken)
      expect(persist).not.toHaveBeenCalled()
    } finally {
      one.mockRestore()
      persist.mockRestore()
    }
  })
})
