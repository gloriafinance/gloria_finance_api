import { AccountType } from "./enums/AccountType.enum"
import { IdentifyEntity } from "@/Shared/adapter/IdentifyEntity.adapter"
import { DateBR } from "@/Shared/helpers/date"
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
  private lastMove: Date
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
    account.lastMove = plainData.lastMove ?? plainData.lastUpdate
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
    this.lastMove = DateBR()
  }

  increaseBalance(amount: number) {
    this.balance += amount
    this.lastMove = DateBR()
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
      lastUpdate: this.lastMove,
      createdAt: this.createdAt,
      source: this.source,
      symbol: this.symbol,
    }
  }
}
