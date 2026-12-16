import {
  AvailabilityAccount,
  AvailabilityAccountMaster,
} from "@/Financial/domain"
import type { IRepository } from "@abejarano/ts-mongodb-criteria"

export interface IAvailabilityAccountMasterRepository extends IRepository<AvailabilityAccountMaster> {
  applyMovement(params: {
    account: AvailabilityAccount
    amount: number
    operationType: "MONEY_IN" | "MONEY_OUT"
    period: { year: number; month: number }
    financialRecordId?: string
  }): Promise<void>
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
