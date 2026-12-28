import type { Criteria, Paginate } from "@abejarano/ts-mongodb-criteria"
import type {
  McpAuthorizationAttempt,
  McpAttemptStatus,
} from "../McpAuthorizationAttempt"
import type { McpGrant } from "../McpGrant"

export interface IMcpAuthorizationAttemptRepository {
  start(attempt: McpAuthorizationAttempt): Promise<void>
  one(filter: { attemptId: string }): Promise<McpAuthorizationAttempt | null>
  list(criteria: Criteria): Promise<Paginate<McpAuthorizationAttempt>>
  bind(attempt: McpAuthorizationAttempt, grant: McpGrant): Promise<void>
  claim(attempt: McpAuthorizationAttempt): Promise<void>
  complete(attempt: McpAuthorizationAttempt, grant: McpGrant): Promise<boolean>
  cancel(
    attempt: McpAuthorizationAttempt,
    expected: McpAttemptStatus,
    grant: McpGrant | null
  ): Promise<void>
}
