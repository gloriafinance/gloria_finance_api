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
})
