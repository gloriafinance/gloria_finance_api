import { Bank } from "@/Banking/domain"
import type { MongoTransaction } from "@abejarano/ts-mongodb-criteria"

export interface IBankRepository {
  upsert(bank: Bank): Promise<void>

  all(churchId: string): Promise<Bank[]>

  findById(
    bankId: string,
    transaction?: MongoTransaction
  ): Promise<Bank | undefined>
}
