import {
  MongoRepository,
  MongoTransaction,
} from "@abejarano/ts-mongodb-criteria"
import type { IBankRepository } from "@/Banking/domain/interfaces/BankRepository.interface"
import { Bank } from "@/Banking/domain/Bank"
import { Collection } from "mongodb"

export class BankMongoRepository
  extends MongoRepository<Bank>
  implements IBankRepository
{
  private static instance: BankMongoRepository

  private constructor() {
    super(Bank)
  }

  static getInstance(): BankMongoRepository {
    if (!BankMongoRepository.instance) {
      BankMongoRepository.instance = new BankMongoRepository()
    }
    return BankMongoRepository.instance
  }

  override async upsert(bank: Bank): Promise<void> {
    const collection = await this.collection<Bank>()

    await collection.updateOne(
      { churchId: bank.getChurchId() },
      { $pull: { banks: { bankId: bank.getBankId() } } }
    )

    await collection.updateOne(
      { churchId: bank.getChurchId() },
      { $push: { banks: bank.toPrimitives() } },
      { upsert: true }
    )
  }

  async findById(
    bankId: string,
    transaction?: MongoTransaction
  ): Promise<Bank | undefined> {
    const collection = await this.collection()
    const session = MongoTransaction.sessionFor(transaction)

    const result = await collection.findOne<any>(
      { "banks.bankId": bankId },
      { projection: { _id: 1, churchId: 1, "banks.$": 1 }, session }
    )

    if (!result) {
      return undefined
    }

    return Bank.fromPrimitives({
      id: result._id.toString(),
      churchId: result.churchId,
      ...result.banks[0],
    })
  }

  async all(churchId: string): Promise<Bank[]> {
    const collection = await this.collection()

    const result = await collection.findOne<any>(
      {
        churchId,
      },
      {
        projection: {
          _id: 1,
          churchId: 1,
          banks: 1,
        },
      }
    )

    if (!result || !("banks" in result)) {
      return []
    }

    return result.banks.map((bank: any) =>
      Bank.fromPrimitives({
        id: result._id.toString(),
        churchId: result.churchId,
        ...bank,
      })
    )
  }

  protected ensureIndexes(collection: Collection): Promise<void> {
    return Promise.resolve(undefined)
  }
}
