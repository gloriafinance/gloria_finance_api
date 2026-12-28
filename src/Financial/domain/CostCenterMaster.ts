import { requireFinancialCurrencySymbol } from "./FinancialCurrencySymbol"
import { CostCenter } from "@/FinanceConfig/domain"
import { DateBR } from "@/Shared/helpers"
import MasterBalanceIdentifier from "../applications/helpers/MasterBalanceIdentifier"
import {
  AggregateRoot,
  type AggregateRelations,
} from "@abejarano/ts-mongodb-criteria"

export class CostCenterMaster extends AggregateRoot {
  static collectionName(): string {
    return "cost_centers_master"
  }

  static relations(): AggregateRelations {
    return {}
  }

  private costCenterMasterId: string | undefined
  private costCenter: {
    costCenterId: string
    costCenterName: string
  }
  private churchId: string
  private month: number
  private year: number
  private total: number
  private lastMove: Date
  private symbol: string

  static create(costCenter: CostCenter, symbol: string): CostCenterMaster {
    const costCenterMaster = new CostCenterMaster()

    costCenterMaster.costCenterMasterId = `${MasterBalanceIdentifier(
      costCenter.getCostCenterId()
    )}-${symbol}`

    costCenterMaster.month = new Date().getMonth() + 1
    costCenterMaster.year = new Date().getFullYear()
    costCenterMaster.total = 0
    costCenterMaster.costCenter = {
      costCenterId: costCenter.getCostCenterId(),
      costCenterName: costCenter.getCostCenterName(),
    }
    costCenterMaster.churchId = costCenter.getChurchId()
    costCenterMaster.symbol = symbol

    return costCenterMaster
  }

  static fromPrimitives(plainData: any) {
    const costCenterMaster = new CostCenterMaster()

    costCenterMaster.month = plainData.month
    costCenterMaster.year = plainData.year
    costCenterMaster.total = plainData.total
    costCenterMaster.costCenter = plainData.costCenter
    costCenterMaster.churchId = plainData.churchId
    costCenterMaster.lastMove = plainData.lastMove
    costCenterMaster.symbol = requireFinancialCurrencySymbol(plainData.symbol)

    return costCenterMaster
  }

  updateMaster(total: number, operation: "add" | "subtract" = "add") {
    if (operation === "subtract") {
      this.total -= Number(total)
    } else {
      this.total += Number(total)
    }

    this.lastMove = DateBR()
  }

  getTotal(): number {
    return this.total
  }

  toPrimitives() {
    return {
      costCenterMasterId: this.costCenterMasterId,
      costCenter: this.costCenter,
      churchId: this.churchId,
      month: this.month,
      year: this.year,
      total: this.total,
      lastMove: this.lastMove,
      symbol: this.symbol,
    }
  }
}
