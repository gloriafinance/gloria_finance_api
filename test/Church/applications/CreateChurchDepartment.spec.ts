import { CreateChurchDepartment } from "@/Church/applications/departments/CreateChurchDepartment"
import { ChurchDepartmentAlreadyExists } from "@/Church/domain/exceptions/ChurchDepartmentAlreadyExists.exception"
import { InvalidChurchDepartment } from "@/Church/domain/exceptions/InvalidChurchDepartment.exception"
import type { IChurchDepartmentRepository } from "@/Church/domain/interfaces/ChurchDepartmentRepository.interface"
import type { IChurchRepository } from "@/Church/domain/interfaces/ChurchRepository.interface"
import type { IMemberRepository } from "@/Church/domain/interfaces/MemberRepository.interface"

const createMember = (memberId: string, name: string) =>
  ({
    getMemberId: () => memberId,
    getName: () => name,
  }) as any

describe("CreateChurchDepartment", () => {
  const departmentRepository = {
    list: jest.fn(),
    many: jest.fn(),
    one: jest.fn(),
    upsert: jest.fn(),
    delete: jest.fn(),
  } as unknown as jest.Mocked<IChurchDepartmentRepository>

  const churchRepository = {
    one: jest.fn(),
  } as unknown as jest.Mocked<IChurchRepository>

  const memberRepository = {
    list: jest.fn(),
  } as unknown as jest.Mocked<IMemberRepository>

  beforeEach(() => {
    jest.clearAllMocks()
    churchRepository.one.mockResolvedValue({} as any)
    departmentRepository.one.mockResolvedValue(null)
    departmentRepository.upsert.mockResolvedValue(undefined)
  })

  it("creates a department with leaders resolved from church members", async () => {
    memberRepository.list.mockResolvedValue({
      count: 1,
      nextPag: null,
      results: [createMember("member-1", "Carlos Mendoza")],
    } as any)

    const useCase = new CreateChurchDepartment(
      departmentRepository,
      churchRepository,
      memberRepository
    )

    const department = await useCase.execute({
      churchId: "church-1",
      name: "Louvor",
      leaders: [{ memberId: "member-1", role: "Líder" }],
      currentUserId: "user-1",
    })

    expect(departmentRepository.one).toHaveBeenCalledWith({
      churchId: "church-1",
      nameKey: "louvor",
    })
    expect(department.getLeaders()).toEqual([
      { memberId: "member-1", name: "Carlos Mendoza", role: "Líder" },
    ])
    expect(departmentRepository.upsert).toHaveBeenCalledWith(department)
  })

  it("allows creating a department without leaders", async () => {
    const useCase = new CreateChurchDepartment(
      departmentRepository,
      churchRepository,
      memberRepository
    )

    const department = await useCase.execute({
      churchId: "church-1",
      name: "Missões",
      currentUserId: "user-1",
    })

    expect(memberRepository.list).not.toHaveBeenCalled()
    expect(department.getLeaders()).toEqual([])
  })

  it("rejects a duplicated department name", async () => {
    departmentRepository.one.mockResolvedValue({} as any)

    const useCase = new CreateChurchDepartment(
      departmentRepository,
      churchRepository,
      memberRepository
    )

    await expect(
      useCase.execute({
        churchId: "church-1",
        name: "Louvor",
        currentUserId: "user-1",
      })
    ).rejects.toBeInstanceOf(ChurchDepartmentAlreadyExists)
  })

  it("rejects a leader that is not an approved member of the church", async () => {
    memberRepository.list.mockResolvedValue({
      count: 0,
      nextPag: null,
      results: [],
    } as any)

    const useCase = new CreateChurchDepartment(
      departmentRepository,
      churchRepository,
      memberRepository
    )

    await expect(
      useCase.execute({
        churchId: "church-1",
        name: "Louvor",
        leaders: [{ memberId: "member-1", role: "Líder" }],
        currentUserId: "user-1",
      })
    ).rejects.toBeInstanceOf(InvalidChurchDepartment)
  })
})
