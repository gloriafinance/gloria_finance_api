import { requireFinancialCurrencySymbol } from "./FinancialCurrencySymbol"
import {
  AggregateRoot,
  type AggregateRelations,
} from "@abejarano/ts-mongodb-criteria"
import IdentifyAvailabilityAccountMaster from "../applications/helpers/MasterBalanceIdentifier"
import { AvailabilityAccount } from "@/FinanceConfig/domain"
import { DateBR } from "@/Shared/helpers"

export class AvailabilityAccountMaster extends AggregateRoot {
  static collectionName(): string {
    return "availability_accounts_master"
  }

  static relations(): AggregateRelations {
    return {}
  }

  private churchId: string
  private availabilityAccount: {
    availabilityAccountId: string
    accountName: string
    symbol: string
  }
  private availabilityAccountMasterId: string
  private month: number
  private year: number
  private totalOutput: number
  private totalInput: number
  private updatedAt?: Date

  static create(availabilityAccount: AvailabilityAccount) {
    const availabilityAccountMaster = new AvailabilityAccountMaster()

    availabilityAccountMaster.month = new Date().getMonth() + 1
    availabilityAccountMaster.year = new Date().getFullYear()
    availabilityAccountMaster.totalOutput = 0
    availabilityAccountMaster.totalInput = 0
    availabilityAccountMaster.availabilityAccount = {
      availabilityAccountId: availabilityAccount.getAvailabilityAccountId(),
      accountName: availabilityAccount.getAccountName(),
      symbol: availabilityAccount.getSymbol(),
    }
    availabilityAccount.getAvailabilityAccountId()
    availabilityAccountMaster.availabilityAccountMasterId =
      IdentifyAvailabilityAccountMaster(
        availabilityAccount.getAvailabilityAccountId()
      )
    availabilityAccountMaster.churchId = availabilityAccount.getChurchId()

    availabilityAccountMaster.updatedAt = DateBR()

    return availabilityAccountMaster
  }

  static fromPrimitives(plainData: any) {
    const availabilityAccountMaster = new AvailabilityAccountMaster()

    availabilityAccountMaster.month = plainData.month
    availabilityAccountMaster.year = plainData.year
    availabilityAccountMaster.totalOutput = plainData.totalOutput
    availabilityAccountMaster.totalInput = plainData.totalInput
    requireFinancialCurrencySymbol(plainData.availabilityAccount?.symbol)
    availabilityAccountMaster.availabilityAccount =
      plainData.availabilityAccount
    availabilityAccountMaster.availabilityAccountMasterId =
      plainData.availabilityAccountMasterId
    availabilityAccountMaster.churchId = plainData.churchId

    return availabilityAccountMaster
  }

  getAvailabilityAccountMasterId(): string {
    return this.availabilityAccountMasterId
  }

  getBalance(): number {
    return this.totalInput - this.totalOutput
  }

  getIncome(): number {
    return this.totalInput
  }

  getExpenses(): number {
    return this.totalOutput
  }

  updateMaster(
    amount: number,
    operationType: "MONEY_IN" | "MONEY_OUT"
  ): AvailabilityAccountMaster {
    if (operationType === "MONEY_IN") {
      this.totalInput += amount
    } else {
      this.totalOutput += amount
    }

    this.updatedAt = DateBR()
    return this
  }

  toPrimitives() {
    return {
      month: this.month,
      year: this.year,
      totalOutput: this.totalOutput,
      totalInput: this.totalInput,
      availabilityAccount: this.availabilityAccount,
      availabilityAccountMasterId: this.availabilityAccountMasterId,
      churchId: this.churchId,
      updatedAt: this.updatedAt,
    }
  }
}
