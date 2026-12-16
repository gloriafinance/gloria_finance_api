import { Purchase, PurchaseOperationConflict } from "../../domain"
import type { IPurchaseRepository } from "../../domain/interfaces"
import {
  Criteria,
  MongoRepository,
  type Paginate,
} from "@abejarano/ts-mongodb-criteria"
import { Collection } from "mongodb"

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

  async persistIdempotently(purchase: Purchase): Promise<Purchase> {
    const operationId = purchase.getOperationId()
    const fingerprint = purchase.getOperationFingerprint()
    if (!operationId || !fingerprint) {
      throw new Error("Purchase idempotency requires an operation identity")
    }

    const collection = await this.collection()
    const document = await collection.findOneAndUpdate(
      { churchId: purchase.toPrimitives().churchId, operationId },
      { $setOnInsert: purchase.toPrimitives() },
      { upsert: true, returnDocument: "after" }
    )

    if (!document) {
      throw new Error("Purchase operation could not be persisted")
    }

    const persisted = Purchase.fromPrimitives({
      ...document,
      id: document._id.toString(),
    })
    if (persisted.getOperationFingerprint() !== fingerprint) {
      throw new PurchaseOperationConflict(operationId)
    }

    return persisted
  }

  override async delete(purchaseIds: string[]): Promise<void> {
    const collection = await this.collection()

    await collection.deleteMany({ purchaseId: { $in: purchaseIds } })
  }

  override list(criteria: Criteria): Promise<Paginate<Purchase>>

  override list(purchaseIds: string[]): Promise<Purchase[]>
  override async list(
    purchaseIds: string[] | Criteria
  ): Promise<Purchase[] | Paginate<Purchase>> {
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
        { churchId: 1, operationId: 1 },
        {
          unique: true,
          partialFilterExpression: {
            operationId: { $type: "string" },
          },
          name: "idx_purchases_operation_unique",
        }
      )
      .then(() => undefined)
  }
}
