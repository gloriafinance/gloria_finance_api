import { ChurchDepartment } from "@/Church/domain/ChurchDepartment"
import { InvalidChurchDepartment } from "@/Church/domain/exceptions/InvalidChurchDepartment.exception"

const baseParams = {
  churchId: "church-1",
  name: "Louvor & Adoração",
  createdByUserId: "user-1",
}

describe("ChurchDepartment", () => {
  it("creates a department without leaders", () => {
    const department = ChurchDepartment.create(baseParams)

    expect(department.getDepartmentId()).toMatch(/^urn:department:/)
    expect(department.getChurchId()).toBe("church-1")
    expect(department.getName()).toBe("Louvor & Adoração")
    expect(department.getNameKey()).toBe("louvor & adoracao")
    expect(department.getIsActive()).toBe(true)
    expect(department.getLeaders()).toEqual([])
  })

  it("requires a role for every leader", () => {
    expect(() =>
      ChurchDepartment.create({
        ...baseParams,
        leaders: [{ memberId: "member-1", name: "John", role: "  " }],
      })
    ).toThrow(InvalidChurchDepartment)
  })

  it("rejects more than ten leaders", () => {
    const leaders = Array.from({ length: 11 }).map((_, index) => ({
      memberId: `member-${index}`,
      name: `Leader ${index}`,
      role: "Líder",
    }))

    expect(() =>
      ChurchDepartment.create({
        ...baseParams,
        leaders,
      })
    ).toThrow(InvalidChurchDepartment)
  })

  it("rejects the same member as leader more than once", () => {
    expect(() =>
      ChurchDepartment.create({
        ...baseParams,
        leaders: [
          { memberId: "member-1", name: "John", role: "Líder" },
          { memberId: "member-1", name: "John", role: "Co-líder" },
        ],
      })
    ).toThrow(InvalidChurchDepartment)
  })

  it("normalizes leader names and roles", () => {
    const department = ChurchDepartment.create({
      ...baseParams,
      leaders: [{ memberId: "member-1", name: " John ", role: " Líder " }],
    })

    expect(department.getLeaders()).toEqual([
      { memberId: "member-1", name: "John", role: "Líder" },
    ])
  })

  it("persists nameKey and round-trips two departments", () => {
    const first = ChurchDepartment.create({
      ...baseParams,
      name: "Louvor",
    })
    const second = ChurchDepartment.create({
      ...baseParams,
      name: "Missões",
    })

    const firstStored = first.toPrimitives()
    const secondStored = second.toPrimitives()

    expect(firstStored.nameKey).toBe("louvor")
    expect(secondStored.nameKey).toBe("missoes")

    const firstRestored = ChurchDepartment.fromPrimitives(firstStored)
    const secondRestored = ChurchDepartment.fromPrimitives(secondStored)

    expect(firstRestored.getNameKey()).toBe("louvor")
    expect(secondRestored.getNameKey()).toBe("missoes")
  })

  it("rejects persisted departments with missing required fields", () => {
    const stored = ChurchDepartment.create(baseParams).toPrimitives()

    expect(() =>
      ChurchDepartment.fromPrimitives({ ...stored, nameKey: undefined })
    ).toThrow(InvalidChurchDepartment)
    expect(() =>
      ChurchDepartment.fromPrimitives({ ...stored, isActive: undefined })
    ).toThrow(InvalidChurchDepartment)
    expect(() =>
      ChurchDepartment.fromPrimitives({ ...stored, leaders: undefined })
    ).toThrow(InvalidChurchDepartment)
    expect(() =>
      ChurchDepartment.fromPrimitives({ ...stored, createdAt: undefined })
    ).toThrow(InvalidChurchDepartment)
    expect(() =>
      ChurchDepartment.fromPrimitives({
        ...stored,
        createdByUserId: undefined,
      })
    ).toThrow(InvalidChurchDepartment)
  })

  it("rejects a persisted nameKey that does not match the name", () => {
    const stored = ChurchDepartment.create(baseParams).toPrimitives()

    expect(() =>
      ChurchDepartment.fromPrimitives({ ...stored, nameKey: "otro" })
    ).toThrow(InvalidChurchDepartment)
  })
})
