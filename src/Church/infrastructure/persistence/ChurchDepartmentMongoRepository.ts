import { MongoRepository } from "@abejarano/ts-mongodb-criteria"
import { Collection } from "mongodb"
import { ChurchDepartment } from "../../domain/ChurchDepartment"
import type { IChurchDepartmentRepository } from "../../domain/interfaces/ChurchDepartmentRepository.interface"

export class ChurchDepartmentMongoRepository
  extends MongoRepository<ChurchDepartment>
  implements IChurchDepartmentRepository
{
  private static instance: ChurchDepartmentMongoRepository

  private constructor() {
    super(ChurchDepartment)
  }

  static getInstance(): ChurchDepartmentMongoRepository {
    if (ChurchDepartmentMongoRepository.instance) {
      return ChurchDepartmentMongoRepository.instance
    }
    ChurchDepartmentMongoRepository.instance =
      new ChurchDepartmentMongoRepository()
    return ChurchDepartmentMongoRepository.instance
  }

  protected async ensureIndexes(collection: Collection): Promise<void> {
    await collection.createIndex(
      { churchId: 1, nameKey: 1 },
      {
        unique: true,
        name: "idx_church_department_name",
        background: true,
      }
    )

    await collection.createIndex(
      { churchId: 1, isActive: 1, nameKey: 1 },
      {
        name: "idx_church_department_active_name",
        background: true,
      }
    )

    await collection.createIndex(
      { churchId: 1, "leaders.memberId": 1 },
      {
        name: "idx_church_department_leader",
        background: true,
      }
    )
  }
}
