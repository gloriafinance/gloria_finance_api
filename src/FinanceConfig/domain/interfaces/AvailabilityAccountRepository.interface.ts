import { AvailabilityAccount } from "@/Financial/domain"
import {
  type IRepository,
  type MongoTransaction,
} from "@abejarano/ts-mongodb-criteria"

export interface IAvailabilityAccountRepository extends IRepository<AvailabilityAccount> {
  deleteByAvailabilityAccountId(availabilityAccountId: string): Promise<void>

  updateAdminInfo(params: {
    availabilityAccountId: string
    churchId: string
    accountName: string
    active: boolean
  }): Promise<void>

  adjustBalance(
    params: {
      availabilityAccountId: string
      churchId: string
      delta: number
      lastMove: Date
    },
    transaction?: MongoTransaction
  ): Promise<void>
}
