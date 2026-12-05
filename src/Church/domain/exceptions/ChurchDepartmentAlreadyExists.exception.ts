import { DomainException } from "@/Shared/domain"

export class ChurchDepartmentAlreadyExists extends DomainException {
  name = "CHURCH_DEPARTMENT_ALREADY_EXISTS"
  message = "A church department with this name already exists"
}
