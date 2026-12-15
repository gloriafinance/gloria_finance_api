import { Purchase } from "../Purchase"
import { Criteria, type Paginate } from "@abejarano/ts-mongodb-criteria"

export interface IPurchaseRepository {
  upsert(purchase: Purchase): Promise<void>

  persistIdempotently(purchase: Purchase): Promise<Purchase>

  list(criteria: Criteria): Promise<Paginate<Purchase>>

  list(purchaseIds: string[]): Promise<Purchase[]>

  delete(purchaseIds: string[]): Promise<void>
}
