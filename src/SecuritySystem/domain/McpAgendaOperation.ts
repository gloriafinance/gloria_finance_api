import { randomUUID } from "node:crypto"
import {
  AggregateRoot,
  type AggregateRelations,
} from "@abejarano/ts-mongodb-criteria"
import type { CreateScheduleEventBody } from "@/Schedule/domain"
import type { McpGrantReference } from "./McpGrant"

type Base = McpGrantReference & { operationId: string; expiresAt: Date }
type Data = Base &
  (
    | { status: "PENDING"; body: CreateScheduleEventBody; purgeAt: Date }
    | { status: "CONFIRMING" | "REJECTED" }
    | { status: "CREATED"; scheduleId: string }
  )

export class McpAgendaOperation extends AggregateRoot {
  private constructor(private readonly data: Data) {
    super()
  }
  static collectionName(): string {
    return "mcp_agenda_operations"
  }
  static relations(): AggregateRelations {
    return {}
  }
  static create(
    reference: McpGrantReference,
    body: CreateScheduleEventBody,
    now: Date
  ) {
    const expiresAt = new Date(now.getTime() + 15 * 60 * 1000)
    return new McpAgendaOperation({
      ...reference,
      operationId: randomUUID(),
      expiresAt,
      purgeAt: new Date(expiresAt.getTime() + 60 * 60 * 1000),
      status: "PENDING",
      body,
    })
  }
  static fromPrimitives(data: Data): McpAgendaOperation {
    return new McpAgendaOperation(data)
  }
  toPrimitives(): Data {
    return this.data
  }
}
