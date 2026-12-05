import {
  Criteria,
  Filters,
  Operator,
  Order,
} from "@abejarano/ts-mongodb-criteria"
import { Logger } from "@/Shared/adapter/CustomLogger"
import { ChurchDepartment } from "@/Church/domain/ChurchDepartment"
import type { IChurchDepartmentRepository } from "@/Church/domain/interfaces/ChurchDepartmentRepository.interface"
import type { ListChurchDepartmentsRequest } from "@/Church/domain/requests/ChurchDepartment.request"

export class ListChurchDepartments {
  private readonly logger = Logger(ListChurchDepartments.name)

  constructor(
    private readonly departmentRepository: IChurchDepartmentRepository
  ) {}

  async execute(request: ListChurchDepartmentsRequest) {
    this.logger.info("Listing church departments", request)

    const filters: Array<Map<string, any>> = [
      new Map<string, any>([
        ["field", "churchId"],
        ["operator", Operator.EQUAL],
        ["value", request.churchId],
      ]),
    ]

    if (typeof request.isActive === "boolean") {
      filters.push(
        new Map<string, any>([
          ["field", "isActive"],
          ["operator", Operator.EQUAL],
          ["value", request.isActive],
        ])
      )
    }

    const searchKey = ChurchDepartment.normalizeNameKey(request.search ?? "")
    if (searchKey) {
      filters.push(
        new Map<string, any>([
          ["field", "nameKey"],
          ["operator", Operator.CONTAINS],
          ["value", searchKey],
        ])
      )
    }

    return this.departmentRepository.list(
      new Criteria(
        Filters.fromValues(filters),
        Order.asc("nameKey"),
        Number(request.perPage),
        Number(request.page)
      )
    )
  }
}
