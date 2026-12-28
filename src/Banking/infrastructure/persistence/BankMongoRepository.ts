import {
  MongoRepository,
  MongoTransaction,
  type MongoReadOptions,
} from "@abejarano/ts-mongodb-criteria"
import type { IBankRepository } from "@/Banking/domain/interfaces/BankRepository.interface"
import { Bank } from "@/Banking/domain/Bank"
import { Collection } from "mongodb"
import { GenericException } from "@/Shared/domain"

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

  // A Bank is embedded in a Church. The inherited one() would hydrate the
  // root as a bank; support the exact tenant-bound bank lookup instead.
  override async one(
    filter: object,
    options?: MongoReadOptions
  ): Promise<Bank | null> {
    if (
      !filter ||
      typeof filter !== "object" ||
      Reflect.ownKeys(filter).length !== 2 ||
      !("churchId" in filter) ||
      !("bankId" in filter) ||
      typeof filter.churchId !== "string" ||
      !filter.churchId ||
      filter.churchId.trim() !== filter.churchId ||
      typeof filter.bankId !== "string" ||
      !filter.bankId ||
      filter.bankId.trim() !== filter.bankId ||
      options?.relations?.length ||
      options?.joins?.length
    ) {
      throw new GenericException("An exact church and bank are required")
    }
    const { churchId, bankId } = filter
    const session = MongoTransaction.sessionFor(options?.transaction)
    const collection = await this.collection()
    const roots = await collection
      .find(
        { churchId, "banks.bankId": bankId },
        { projection: { _id: 1, churchId: 1, banks: 1 }, session }
      )
      .limit(2)
      .toArray()
    const root = roots[0]
    if (
      roots.length !== 1 ||
      !root ||
      root.churchId !== churchId ||
      !Array.isArray(root.banks)
    )
      return null

    // Mongo equality also matches array values. Reject ambiguous ID matches,
    // duplicate embedded banks and conflicting explicit embedded ownership.
    const matches = root.banks.filter(
      (bank) =>
        bank?.bankId === bankId ||
        (Array.isArray(bank?.bankId) && bank.bankId.includes(bankId))
    )
    if (matches.length !== 1) return null
    const bank = matches[0]
    if (
      bank.bankId !== bankId ||
      (bank.churchId !== undefined && bank.churchId !== churchId)
    )
      return null

    const result = Bank.fromPrimitives({ ...bank, churchId })
    if (result.getChurchId() !== churchId || result.getBankId() !== bankId)
      return null
    return result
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
