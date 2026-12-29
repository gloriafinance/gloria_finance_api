import type { IRepository } from "@abejarano/ts-mongodb-criteria"
import type { McpPurchaseOperation } from "../McpPurchaseOperation"

export interface IMcpPurchaseOperationRepository extends Pick<
  IRepository<McpPurchaseOperation>,
  "one"
> {
  create(operation: McpPurchaseOperation): Promise<void>
  beginConfirmation(
    operation: McpPurchaseOperation,
    invoice: string,
    now: Date
  ): Promise<boolean>
  completeConfirmation(
    operation: McpPurchaseOperation,
    confirmedAt: Date,
    purchaseId: string,
    invoice: string
  ): Promise<boolean>
  cancelPending(
    operation: McpPurchaseOperation,
    cancelledAt: Date
  ): Promise<boolean>
}
