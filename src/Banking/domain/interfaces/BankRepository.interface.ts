import { Bank } from "@/Banking/domain"
import type {
  MongoReadOptions,
  MongoTransaction,
} from "@abejarano/ts-mongodb-criteria"

export interface IBankRepository {
  upsert(bank: Bank): Promise<void>

  all(churchId: string): Promise<Bank[]>

  one(filter: object, options?: MongoReadOptions): Promise<Bank | null>

  findById(
    bankId: string,
    transaction?: MongoTransaction
  ): Promise<Bank | undefined>
}
