import { DomainException } from "@/Shared/domain"

export class ChurchDepartmentNotFound extends DomainException {
  name = "CHURCH_DEPARTMENT_NOT_FOUND"
  message = "The church department not found"
}
