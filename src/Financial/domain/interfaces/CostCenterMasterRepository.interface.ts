import { CostCenterMaster } from "@/Financial/domain"
import type { MongoTransaction } from "@abejarano/ts-mongodb-criteria"

export interface ICostCenterMasterRepository {
  incrementTotal(
    params: {
      churchId: string
      costCenterId: string
      costCenterName: string
      symbol: string
      amount: number
      operation?: "add" | "subtract"
      period: { year: number; month: number }
      lastMove: Date
    },
    transaction?: MongoTransaction
  ): Promise<void>

  findById(
    costCenterMasterId: string,
    churchId: string,
    transaction?: MongoTransaction
  ): Promise<CostCenterMaster | undefined>

  search(
    churchId: string,
    month: number,
    year: number
  ): Promise<CostCenterMaster[]>

  upsert(
    costCenterMaster: CostCenterMaster,
    transaction?: MongoTransaction
  ): Promise<void>

  rebuildCostCentersMaster(filter: {
    churchId: string
    year: number
    month?: number
  }): Promise<void>

  fetchCostCenters(filter: {
    churchId: string
    year: number
    month?: number
  }): Promise<CostCenterMaster[]>
}
