import type {
  IRepository,
  MongoTransaction,
} from "@abejarano/ts-mongodb-criteria"
import type { McpExpenseOperation } from "../McpExpenseOperation"

export interface IMcpExpenseOperationRepository extends Pick<
  IRepository<McpExpenseOperation>,
  "one"
> {
  create(operation: McpExpenseOperation): Promise<void>
  confirmPending(
    operation: McpExpenseOperation,
    confirmedAt: Date,
    transaction: MongoTransaction
  ): Promise<boolean>
  cancelPending(
    operation: McpExpenseOperation,
    cancelledAt: Date
  ): Promise<boolean>
}
