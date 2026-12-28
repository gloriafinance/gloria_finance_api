import type { IRepository } from "@abejarano/ts-mongodb-criteria"
import type { McpIncomeOperation } from "../McpIncomeOperation"

export interface IMcpIncomeOperationRepository extends Pick<
  IRepository<McpIncomeOperation>,
  "one"
> {
  create(operation: McpIncomeOperation): Promise<void>
}
