import type {
  IRepository,
  MongoTransaction,
} from "@abejarano/ts-mongodb-criteria"
import type { McpIncomeOperation } from "../McpIncomeOperation"

export interface IMcpIncomeOperationRepository extends Pick<
  IRepository<McpIncomeOperation>,
  "one"
> {
  create(operation: McpIncomeOperation): Promise<void>
  confirmPending(
    operation: McpIncomeOperation,
    confirmedAt: Date,
    transaction: MongoTransaction
  ): Promise<boolean>
  cancelPending(
    operation: McpIncomeOperation,
    cancelledAt: Date
  ): Promise<boolean>
}
