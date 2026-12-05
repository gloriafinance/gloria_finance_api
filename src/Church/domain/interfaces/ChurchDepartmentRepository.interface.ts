import type { IRepository } from "@abejarano/ts-mongodb-criteria"
import { ChurchDepartment } from "../ChurchDepartment"

export interface IChurchDepartmentRepository extends IRepository<ChurchDepartment> {}
