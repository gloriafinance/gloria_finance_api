import { Purchase } from "../../domain"
import type { IPurchaseRepository } from "../../domain/interfaces"
import type { Purchase as PurchaseModel } from "../../domain/models"
import {
  Criteria,
  MongoRepository,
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

  // @ts-expect-error The overload preserves the repository read-model contract.
  override list(criteria: Criteria): Promise<Paginate<PurchaseModel>>

  // @ts-expect-error The overload preserves the repository entity lookup contract.
  override list(purchaseIds: string[]): Promise<Purchase[]>
  // The inherited aggregate list returns the domain aggregate, while this
  // repository's public search contract intentionally returns its read model.
  // @ts-expect-error The overload above preserves the repository read-model contract.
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

  async initializeIndexes(): Promise<void> {
    await this.ensureIndexesOnce()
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
