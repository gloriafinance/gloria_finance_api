import type { McpGrant } from "../McpGrant"

export interface IMcpGrantRepository {
  // Insert only. Reject a second PENDING/ACTIVE generation for the same tuple.
  provision(grant: McpGrant): Promise<void>
  // Lookup of the exact immutable generation; no arbitrary queries/options.
  one(filter: { grantId: string }): Promise<McpGrant | null>
  // Compare-and-set a specific pending generation; never upsert.
  activate(grant: McpGrant): Promise<boolean>
  // Revoke this generation only, including a pending one; idempotent.
  revoke(grant: McpGrant): Promise<void>
}
