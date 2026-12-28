import { AccountType } from "./enums/AccountType.enum"
import { IdentifyEntity } from "@/Shared/adapter/IdentifyEntity.adapter"
import { DateBR } from "@/Shared/helpers/date"
import { GenericException } from "@/Shared/domain"
import {
  AggregateRoot,
  type AggregateRelations,
} from "@abejarano/ts-mongodb-criteria"

export class AvailabilityAccount extends AggregateRoot {
  static collectionName(): string {
    return "availability_accounts"
  }

  static relations(): AggregateRelations {
    return {}
  }

  private churchId: string
  private availabilityAccountId: string
  private accountName: string
  private balance: number
  private active: boolean
  private accountType: AccountType
  private lastUpdate: Date | null | undefined = null
  private createdAt: Date
  private source?: any
  private symbol: string

  static create(
    churchId: string,
    accountName: string,
    active: boolean,
    accountType: AccountType,
    symbol: string,
    source?: any,
    balance = 0
  ): AvailabilityAccount {
    const account: AvailabilityAccount = new AvailabilityAccount()
    account.churchId = churchId
    account.availabilityAccountId = IdentifyEntity.get(`availabilityAccount`)
    account.accountName = accountName
    account.balance = balance
    account.active = active
    account.accountType = accountType
    account.createdAt = DateBR()
    account.source = source
    account.symbol = symbol

    return account
  }

  static fromPrimitives(plainData: any): AvailabilityAccount {
    const account: AvailabilityAccount = new AvailabilityAccount()
    account.churchId = plainData.churchId
    account.availabilityAccountId = plainData.availabilityAccountId
    account.accountName = plainData.accountName
    account.balance = plainData.balance
    account.active = plainData.active
    account.accountType = plainData.accountType
    account.lastUpdate = plainData.lastUpdate
    account.createdAt = plainData.createdAt
    account.source = plainData.source
    account.symbol = plainData.symbol

    return account
  }

  getSource() {
    return this.source
  }

  getChurchId() {
    return this.churchId
  }

  getAccountName() {
    return this.accountName
  }

  getAvailabilityAccountId() {
    return this.availabilityAccountId
  }

  getBalance(): number {
    return this.balance
  }

  isActive(): boolean {
    return this.active
  }

  /** Last applied movement date, null when no timestamp was recorded. */
  getLastUpdate(): Date | null {
    if (this.lastUpdate === null) return null
    if (
      !(this.lastUpdate instanceof Date) ||
      !Number.isFinite(this.lastUpdate.getTime())
    ) {
      throw new GenericException("Invalid availability account timestamp")
    }
    return this.lastUpdate
  }

  getType(): AccountType {
    return this.accountType
  }

  setAccountName(accountName: string) {
    this.accountName = accountName
  }

  enable() {
    this.active = true
  }

  disable() {
    this.active = false
  }

  decreaseBalance(amount: number) {
    this.balance -= amount
    this.lastUpdate = DateBR()
  }

  increaseBalance(amount: number) {
    this.balance += amount
    this.lastUpdate = DateBR()
  }

  getSymbol() {
    return this.symbol
  }

  toPrimitives() {
    return {
      churchId: this.churchId,
      availabilityAccountId: this.availabilityAccountId,
      accountName: this.accountName,
      balance: this.balance,
      active: this.active,
      accountType: this.accountType,
      lastUpdate: this.lastUpdate,
      createdAt: this.createdAt,
      source: this.source,
      symbol: this.symbol,
    }
  }
}
