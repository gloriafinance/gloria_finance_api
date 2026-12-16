import { AvailabilityAccount } from "@/Financial/domain"
import { type IRepository } from "@abejarano/ts-mongodb-criteria"
import type { TypeOperationMoney } from "@/Financial/domain"

export interface IAvailabilityAccountRepository extends IRepository<AvailabilityAccount> {
  deleteByAvailabilityAccountId(availabilityAccountId: string): Promise<void>

  applyMovement(params: {
    availabilityAccountId: string
    churchId: string
    financialRecordId?: string
    amount: number
    operationType: TypeOperationMoney
  }): Promise<AvailabilityAccount | null>
}
