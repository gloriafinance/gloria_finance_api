import { Logger } from "@/Shared/adapter/CustomLogger"
import { ChurchDepartment } from "@/Church/domain/ChurchDepartment"
import { ChurchDepartmentAlreadyExists } from "@/Church/domain/exceptions/ChurchDepartmentAlreadyExists.exception"
import { ChurchNotFound } from "@/Church/domain/exceptions/ChurchNotFound.exception"
import type { CreateChurchDepartmentRequest } from "@/Church/domain/requests/ChurchDepartment.request"
import type { IChurchDepartmentRepository } from "@/Church/domain/interfaces/ChurchDepartmentRepository.interface"
import type { IChurchRepository } from "@/Church/domain/interfaces/ChurchRepository.interface"
import type { IMemberRepository } from "@/Church/domain/interfaces/MemberRepository.interface"
import { resolveChurchDepartmentLeaders } from "./resolveChurchDepartmentLeaders"

export class CreateChurchDepartment {
  private readonly logger = Logger(CreateChurchDepartment.name)

  constructor(
    private readonly departmentRepository: IChurchDepartmentRepository,
    private readonly churchRepository: IChurchRepository,
    private readonly memberRepository: IMemberRepository
  ) {}

  async execute(
    request: CreateChurchDepartmentRequest
  ): Promise<ChurchDepartment> {
    this.logger.info("Creating church department", request)

    const church = await this.churchRepository.one({
      churchId: request.churchId,
    })
    if (!church) {
      throw new ChurchNotFound()
    }

    const normalizedName = ChurchDepartment.normalizeName(request.name)
    const nameKey = ChurchDepartment.normalizeNameKey(normalizedName)
    const existing = await this.departmentRepository.one({
      churchId: request.churchId,
      nameKey,
    })
    if (existing) {
      throw new ChurchDepartmentAlreadyExists()
    }

    const leaders = await resolveChurchDepartmentLeaders({
      churchId: request.churchId,
      leaders: request.leaders,
      memberRepository: this.memberRepository,
    })

    const department = ChurchDepartment.create({
      churchId: request.churchId,
      name: normalizedName,
      description: request.description,
      isActive: request.isActive,
      leaders,
      createdByUserId: request.currentUserId,
    })

    await this.departmentRepository.upsert(department)

    return department
  }
}
