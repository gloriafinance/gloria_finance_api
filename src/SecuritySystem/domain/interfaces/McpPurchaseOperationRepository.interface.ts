import type {
  IRepository,
  MongoTransaction,
} from "@abejarano/ts-mongodb-criteria"
import type { McpPurchaseOperation } from "../McpPurchaseOperation"

export interface IMcpPurchaseOperationRepository extends Pick<
  IRepository<McpPurchaseOperation>,
  "one"
> {
  create(operation: McpPurchaseOperation): Promise<void>
  confirmPending(
    operation: McpPurchaseOperation,
    confirmedAt: Date,
    purchaseId: string,
    invoice: string,
    transaction: MongoTransaction
  ): Promise<boolean>
  cancelPending(
    operation: McpPurchaseOperation,
    cancelledAt: Date
  ): Promise<boolean>
}
