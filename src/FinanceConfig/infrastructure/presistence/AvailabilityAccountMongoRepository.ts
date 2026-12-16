import { MongoRepository } from "@abejarano/ts-mongodb-criteria"
import { AvailabilityAccount } from "@/FinanceConfig/domain/AvailabilityAccount"
import type { IAvailabilityAccountRepository } from "@/FinanceConfig/domain/interfaces/AvailabilityAccountRepository.interface"
import { Collection } from "mongodb"
import { TypeOperationMoney } from "@/Financial/domain"

export class AvailabilityAccountMongoRepository
  extends MongoRepository<AvailabilityAccount>
  implements IAvailabilityAccountRepository
{
  private static instance: AvailabilityAccountMongoRepository

  private constructor() {
    super(AvailabilityAccount)
  }

  static getInstance(): AvailabilityAccountMongoRepository {
    if (!this.instance) {
      this.instance = new AvailabilityAccountMongoRepository()
    }
    return this.instance
  }

  async deleteByAvailabilityAccountId(
    availabilityAccountId: string
  ): Promise<void> {
    const collection = await this.collection()
    await collection.deleteOne({ availabilityAccountId })
  }

  async applyMovement(params: {
    availabilityAccountId: string
    churchId: string
    financialRecordId?: string
    amount: number
    operationType: TypeOperationMoney
  }): Promise<AvailabilityAccount | null> {
    const collection = await this.collection()
    const delta =
      params.operationType === TypeOperationMoney.MONEY_IN
        ? Number(params.amount)
        : -Number(params.amount)
    const filter = {
      availabilityAccountId: params.availabilityAccountId,
      churchId: params.churchId,
      ...(params.financialRecordId
        ? { appliedFinancialRecordIds: { $ne: params.financialRecordId } }
        : {}),
    }
    const update: Record<string, unknown> = {
      $inc: { balance: delta },
      $set: { lastUpdate: new Date() },
    }
    if (params.financialRecordId) {
      update.$addToSet = {
        appliedFinancialRecordIds: params.financialRecordId,
      }
    }

    const document = await collection.findOneAndUpdate(filter, update, {
      returnDocument: "after",
    })

    if (document) {
      return AvailabilityAccount.fromPrimitives(document)
    }

    return this.one({
      availabilityAccountId: params.availabilityAccountId,
      churchId: params.churchId,
    })
  }

  protected async ensureIndexes(collection: Collection): Promise<void> {
    await collection.createIndex({ availabilityAccountId: 1 }, { unique: true })
    await collection.createIndex({
      "source.bankId": 1,
    })
  }
}
