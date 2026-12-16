import { Purchase } from "../../domain"
import type { IPurchaseRepository } from "../../domain/interfaces"
import type { Purchase as PurchaseModel } from "../../domain/models"
import {
  Criteria,
  MongoRepository,
  MongoTransaction,
  type Paginate,
} from "@abejarano/ts-mongodb-criteria"
import { Collection } from "mongodb"

const PURCHASE_ID_INDEX = "idx_purchaseId_unique"

export class PurchaseMongoRepository
  extends MongoRepository<Purchase>
  implements IPurchaseRepository
{
  private static instance: PurchaseMongoRepository

  private constructor() {
    super(Purchase)
  }

  static getInstance(): PurchaseMongoRepository {
    if (!this.instance) {
      this.instance = new PurchaseMongoRepository()
    }
    return this.instance
  }

  async delete(purchaseIds: string[]): Promise<void> {
    const collection = await this.collection()

    await collection.deleteMany({ purchaseId: { $in: purchaseIds } })
  }

  override async upsert(
    purchase: Purchase,
    transaction?: MongoTransaction
  ): Promise<void> {
    const collection = await this.collection()
    const session = MongoTransaction.sessionFor(transaction)

    await collection.updateOne(
      { purchaseId: purchase.getPurchaseId() },
      { $set: purchase.toPrimitives() },
      { upsert: true, ...(session ? { session } : {}) }
    )
  }

  override list(criteria: Criteria): Promise<any>

  override list(purchaseIds: string[]): Promise<Purchase[]>
  override async list(
    purchaseIds: string[] | Criteria
  ): Promise<Purchase[] | Paginate<PurchaseModel>> {
    if (purchaseIds instanceof Criteria) {
      return super.list(purchaseIds)
    }

    const collection = await this.collection()

    const purchases = await collection
      .find({ purchaseId: { $in: purchaseIds } })
      .toArray()

    return purchases.map((p) =>
      Purchase.fromPrimitives({ ...p, id: p._id.toString() })
    )
  }

  protected ensureIndexes(collection: Collection): Promise<void> {
    return collection
      .createIndex(
        { purchaseId: 1 },
        { unique: true, background: true, name: PURCHASE_ID_INDEX }
      )
      .then(() => undefined)
  }
}
