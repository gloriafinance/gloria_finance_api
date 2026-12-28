import { DomainException } from "@/Shared/domain/exceptions/domain-exception"

export type McpPurchaseOperationErrorCode =
  | "MCP_PURCHASE_NOT_FOUND"
  | "MCP_PURCHASE_INVALID_INVOICE"
  | "MCP_PURCHASE_SELECTION_CHANGED"
  | "MCP_PURCHASE_OUTCOME_UNKNOWN"

export class McpPurchaseOperationError extends DomainException {
  readonly message = "Purchase operation unavailable"

  constructor(readonly name: McpPurchaseOperationErrorCode) {
    super()
  }
}
