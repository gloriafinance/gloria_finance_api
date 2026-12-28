import { DomainException } from "@/Shared/domain/exceptions/domain-exception"

export type McpIncomeOperationErrorCode =
  | "MCP_INCOME_NOT_FOUND"
  | "MCP_INCOME_SELECTION_CHANGED"
  | "MCP_INCOME_OUTCOME_UNKNOWN"

export class McpIncomeOperationError extends DomainException {
  readonly message = "Income operation unavailable"

  constructor(readonly name: McpIncomeOperationErrorCode) {
    super()
  }
}
