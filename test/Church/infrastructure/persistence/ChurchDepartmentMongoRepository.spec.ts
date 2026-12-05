import { ChurchDepartment } from "@/Church/domain/ChurchDepartment"
import { ChurchDepartmentMongoRepository } from "@/Church/infrastructure/persistence/ChurchDepartmentMongoRepository"

const createFakeCollection = () => {
  const documents: any[] = []

  return {
    documents,
    updateOne: jest.fn(async (filter: any, update: any) => {
      const id = filter._id
      const existing = documents.find((document) => document._id === id)

      if (existing) {
        Object.assign(existing, update.$set)
      } else {
        documents.push({ _id: id, ...update.$set })
      }

      return {
        acknowledged: true,
        matchedCount: existing ? 1 : 0,
        modifiedCount: existing ? 1 : 0,
        upsertedCount: existing ? 0 : 1,
        upsertedId: existing ? null : id,
      }
    }),
    findOne: jest.fn(async (filter: any) => {
      return (
        documents.find((document) =>
          Object.entries(filter).every(([key, value]) => {
            if (value && typeof value === "object" && "$in" in value) {
              return (value.$in as unknown[]).includes(document[key])
            }
            return String(document[key]) === String(value)
          })
        ) ?? null
      )
    }),
  }
}

describe("ChurchDepartmentMongoRepository", () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it("persists nameKey and finds each department by nameKey", async () => {
    const collection = createFakeCollection()
    const repository = ChurchDepartmentMongoRepository.getInstance()

    jest
      .spyOn(repository as any, "collection")
      .mockResolvedValue(collection as any)

    const first = ChurchDepartment.create({
      churchId: "church-1",
      name: "Louvor",
      createdByUserId: "user-1",
    })
    const second = ChurchDepartment.create({
      churchId: "church-1",
      name: "Missões",
      createdByUserId: "user-1",
    })

    await repository.upsert(first)
    await repository.upsert(second)

    const storedFirst = await repository.one({
      churchId: "church-1",
      nameKey: "louvor",
    })
    const storedSecond = await repository.one({
      churchId: "church-1",
      nameKey: "missoes",
    })

    expect(storedFirst?.getName()).toBe("Louvor")
    expect(storedSecond?.getName()).toBe("Missões")
    expect(collection.documents).toHaveLength(2)
    expect(collection.documents.map((document) => document.nameKey)).toEqual(
      expect.arrayContaining(["louvor", "missoes"])
    )
  })
})
