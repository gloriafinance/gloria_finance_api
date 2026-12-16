import {
  AvailabilityAccountMaster,
  TypeOperationMoney,
} from "@/Financial/domain"
import type {
  IRepository,
  MongoTransaction,
} from "@abejarano/ts-mongodb-criteria"

export interface IAvailabilityAccountMasterRepository extends IRepository<AvailabilityAccountMaster> {
  incrementMovement(
    params: {
      availabilityAccountId: string
      churchId: string
      accountName: string
      symbol: string
      amount: number
      operationType: TypeOperationMoney
      period: { year: number; month: number }
      updatedAt: Date
    },
    transaction?: MongoTransaction
  ): Promise<void>

  search(
    churchId: string,
    month: number,
    year: number
  ): Promise<AvailabilityAccountMaster[] | undefined>

  rebuildAvailabilityAccountsMaster(filter: {
    churchId: string
    year: number
    month: number
  }): Promise<void>

  fetchAvailableAccounts(filter: {
    churchId: string
    year: number
    month?: number
  }): Promise<AvailabilityAccountMaster[]>
}
