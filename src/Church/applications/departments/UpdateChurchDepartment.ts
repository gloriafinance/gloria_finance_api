import { Logger } from "@/Shared/adapter/CustomLogger"
import { ChurchDepartment } from "@/Church/domain/ChurchDepartment"
import { ChurchDepartmentAlreadyExists } from "@/Church/domain/exceptions/ChurchDepartmentAlreadyExists.exception"
import { ChurchDepartmentNotFound } from "@/Church/domain/exceptions/ChurchDepartmentNotFound.exception"
import type { UpdateChurchDepartmentRequest } from "@/Church/domain/requests/ChurchDepartment.request"
import type { IChurchDepartmentRepository } from "@/Church/domain/interfaces/ChurchDepartmentRepository.interface"
import type { IMemberRepository } from "@/Church/domain/interfaces/MemberRepository.interface"
import { resolveChurchDepartmentLeaders } from "./resolveChurchDepartmentLeaders"

export class UpdateChurchDepartment {
  private readonly logger = Logger(UpdateChurchDepartment.name)

  constructor(
    private readonly departmentRepository: IChurchDepartmentRepository,
    private readonly memberRepository: IMemberRepository
  ) {}

  async execute(
    request: UpdateChurchDepartmentRequest
  ): Promise<ChurchDepartment> {
    this.logger.info("Updating church department", request)

    const department = await this.departmentRepository.one({
      churchId: request.churchId,
      departmentId: request.departmentId,
    })
    if (!department) {
      throw new ChurchDepartmentNotFound()
    }

    const normalizedName = ChurchDepartment.normalizeName(request.name)
    const nameKey = ChurchDepartment.normalizeNameKey(normalizedName)
    const existing = await this.departmentRepository.one({
      churchId: request.churchId,
      nameKey,
      departmentId: { $ne: request.departmentId },
    })
    if (existing) {
      throw new ChurchDepartmentAlreadyExists()
    }

    const leaders =
      request.leaders !== undefined
        ? await resolveChurchDepartmentLeaders({
            churchId: request.churchId,
            leaders: request.leaders,
            memberRepository: this.memberRepository,
          })
        : undefined

    department.updateDetails({
      name: normalizedName,
      description: request.description,
      isActive: request.isActive,
      leaders,
      updatedByUserId: request.currentUserId,
    })

    await this.departmentRepository.upsert(department)

    return department
  }
}
