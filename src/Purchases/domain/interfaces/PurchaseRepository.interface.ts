import { Purchase } from "../Purchase"
import type { Purchase as PurchaseModel } from "../models"
import {
  Criteria,
  type MongoReadOptions,
  type MongoTransaction,
  type Paginate,
} from "@abejarano/ts-mongodb-criteria"

export interface IPurchaseRepository {
  upsert(purchase: Purchase, transaction?: MongoTransaction): Promise<void>

  one(filter: object, options?: MongoReadOptions): Promise<Purchase | null>

  list(criteria: Criteria): Promise<Paginate<PurchaseModel>>

  list(purchaseIds: string[]): Promise<Purchase[]>

  delete(purchaseIds: string[]): Promise<void>
}
