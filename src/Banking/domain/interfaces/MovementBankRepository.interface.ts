import { MovementBank } from "../MovementBank"
import type { MongoTransaction } from "@abejarano/ts-mongodb-criteria"

export interface IMovementBankRepository {
  upsert(
    movementBank: MovementBank,
    transaction?: MongoTransaction
  ): Promise<void>
}
