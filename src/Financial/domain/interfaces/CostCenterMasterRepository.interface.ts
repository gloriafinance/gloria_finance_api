import { CostCenter, CostCenterMaster } from "@/Financial/domain"

export interface ICostCenterMasterRepository {
  applyMovement(params: {
    costCenter: CostCenter
    availabilityAccount: {
      availabilityAccountId: string
      accountName: string
      accountType: string
      symbol: string
    }
    churchId: string
    costCenterId: string
    amount: number
    operation?: "add" | "subtract"
    period: { year: number; month: number }
    financialRecordId?: string
  }): Promise<void>
  findById(costCenterMasterId: string): Promise<CostCenterMaster | undefined>

  search(
    churchId: string,
    month: number,
    year: number
  ): Promise<CostCenterMaster[]>

  upsert(costCenterMaster: CostCenterMaster): Promise<void>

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
