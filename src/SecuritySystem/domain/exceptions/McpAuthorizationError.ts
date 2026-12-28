import { DomainException } from "@/Shared/domain/exceptions/domain-exception"

export type McpAuthorizationErrorCode =
  | "MCP_INVALID_GRANT_INPUT"
  | "MCP_GRANT_CONFLICT"
  | "MCP_GRANT_INVALID_STATE"
  | "MCP_INVALID_GRANT"
  | "MCP_SCOPE_NOT_GRANTED"
  | "MCP_IDENTITY_NOT_ALLOWED"
  | "MCP_PERMISSION_DENIED"

export class McpAuthorizationError extends DomainException {
  readonly message = "MCP authorization rejected"

  constructor(readonly name: McpAuthorizationErrorCode) {
    super()
  }
}
