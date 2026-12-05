import { Logger } from "@/Shared/adapter/CustomLogger"
import type { ChurchDepartment } from "@/Church/domain/ChurchDepartment"
import { ChurchDepartmentNotFound } from "@/Church/domain/exceptions/ChurchDepartmentNotFound.exception"
import type { IChurchDepartmentRepository } from "@/Church/domain/interfaces/ChurchDepartmentRepository.interface"
import type { ChangeChurchDepartmentStatusRequest } from "@/Church/domain/requests/ChurchDepartment.request"

export class ChangeChurchDepartmentStatus {
  private readonly logger = Logger(ChangeChurchDepartmentStatus.name)

  constructor(
    private readonly departmentRepository: IChurchDepartmentRepository
  ) {}

  async execute(
    request: ChangeChurchDepartmentStatusRequest
  ): Promise<ChurchDepartment> {
    this.logger.info("Changing church department status", request)

    const department = await this.departmentRepository.one({
      churchId: request.churchId,
      departmentId: request.departmentId,
    })
    if (!department) {
      throw new ChurchDepartmentNotFound()
    }

    department.changeStatus(request.isActive, request.currentUserId)
    await this.departmentRepository.upsert(department)

    return department
  }
}
