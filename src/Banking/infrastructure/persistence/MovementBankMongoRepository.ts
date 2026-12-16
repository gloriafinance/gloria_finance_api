import { MongoRepository } from "@abejarano/ts-mongodb-criteria"
import { MovementBank } from "@/Banking/domain"
import type { IMovementBankRepository } from "@/Banking/domain"
import { Collection } from "mongodb"

export class MovementBankMongoRepository
  extends MongoRepository<MovementBank>
  implements IMovementBankRepository
{
  private static instance: MovementBankMongoRepository

  private constructor() {
    super(MovementBank)
  }

  static getInstance(): MovementBankMongoRepository {
    if (!MovementBankMongoRepository.instance) {
      MovementBankMongoRepository.instance = new MovementBankMongoRepository()
    }
    return MovementBankMongoRepository.instance
  }

  async persistIdempotently(movementBank: MovementBank): Promise<void> {
    const financialRecordId = movementBank.getFinancialRecordId()
    if (!financialRecordId) {
      throw new Error("Bank movement idempotency requires a financial record")
    }

    const collection = await this.collection()
    await collection.updateOne(
      { financialRecordId },
      { $setOnInsert: movementBank.toPrimitives() },
      { upsert: true }
    )
  }

  protected ensureIndexes(collection: Collection): Promise<void> {
    return collection
      .createIndex(
        { financialRecordId: 1 },
        {
          unique: true,
          partialFilterExpression: { financialRecordId: { $type: "string" } },
          name: "idx_movement_bank_financial_record_unique",
        }
      )
      .then(() => undefined)
  }
}
