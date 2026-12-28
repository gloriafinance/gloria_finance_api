import { DomainException } from "@/Shared/domain/exceptions/domain-exception"

export type McpExpenseOperationErrorCode =
  | "MCP_EXPENSE_NOT_FOUND"
  | "MCP_EXPENSE_SELECTION_CHANGED"
  | "MCP_EXPENSE_OUTCOME_UNKNOWN"

export class McpExpenseOperationError extends DomainException {
  readonly message = "Expense operation unavailable"

  constructor(readonly name: McpExpenseOperationErrorCode) {
    super()
  }
}
