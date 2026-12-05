import { Logger } from "@/Shared/adapter/CustomLogger"
import type { ChurchDepartment } from "@/Church/domain/ChurchDepartment"
import { ChurchDepartmentNotFound } from "@/Church/domain/exceptions/ChurchDepartmentNotFound.exception"
import type { IChurchDepartmentRepository } from "@/Church/domain/interfaces/ChurchDepartmentRepository.interface"

export class GetChurchDepartment {
  private readonly logger = Logger(GetChurchDepartment.name)

  constructor(
    private readonly departmentRepository: IChurchDepartmentRepository
  ) {}

  async execute(params: {
    churchId: string
    departmentId: string
  }): Promise<ChurchDepartment> {
    this.logger.info("Getting church department", params)

    const department = await this.departmentRepository.one({
      churchId: params.churchId,
      departmentId: params.departmentId,
    })
    if (!department) {
      throw new ChurchDepartmentNotFound()
    }

    return department
  }
}
