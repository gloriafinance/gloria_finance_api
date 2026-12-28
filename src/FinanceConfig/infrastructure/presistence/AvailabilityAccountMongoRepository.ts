import {
  MongoRepository,
  MongoTransaction,
} from "@abejarano/ts-mongodb-criteria"
import { AvailabilityAccount } from "@/FinanceConfig/domain/AvailabilityAccount"
import type { IAvailabilityAccountRepository } from "@/FinanceConfig/domain/interfaces/AvailabilityAccountRepository.interface"
import { AvailabilityAccountNotFound } from "@/Financial/domain"
import { Collection } from "mongodb"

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

  async updateAdminInfo(params: {
    availabilityAccountId: string
    churchId: string
    accountName: string
    active: boolean
  }): Promise<void> {
    const collection = await this.collection()
    const result = await collection.updateOne(
      {
        availabilityAccountId: params.availabilityAccountId,
        churchId: params.churchId,
      },
      {
        $set: {
          accountName: params.accountName,
          active: params.active,
        },
      }
    )

    if (result.matchedCount !== 1) {
      throw new AvailabilityAccountNotFound()
    }
  }

  async adjustBalance(
    params: {
      availabilityAccountId: string
      churchId: string
      delta: number
      lastMove: Date
    },
    transaction?: MongoTransaction
  ): Promise<void> {
    const collection = await this.collection()
    const session = MongoTransaction.sessionFor(transaction)
    const result = await collection.updateOne(
      {
        availabilityAccountId: params.availabilityAccountId,
        churchId: params.churchId,
      },
      {
        $inc: { balance: params.delta },
        $set: { lastUpdate: params.lastMove },
      },
      session ? { session } : undefined
    )

    if (result.matchedCount !== 1) {
      throw new AvailabilityAccountNotFound()
    }
  }

  protected async ensureIndexes(collection: Collection): Promise<void> {
    await collection.createIndex({ availabilityAccountId: 1 }, { unique: true })
    await collection.createIndex({
      "source.bankId": 1,
    })
    await collection.createIndex(
      { churchId: 1, active: 1, _id: -1 },
      { name: "idx_availability_church_active" }
    )
  }
}
