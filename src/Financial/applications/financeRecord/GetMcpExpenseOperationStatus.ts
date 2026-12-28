import type { McpGrantReference } from "@/SecuritySystem/domain/McpGrant"
import { GenericException } from "@/Shared/domain"
import type { IMcpExpenseOperationRepository } from "../../domain/interfaces/McpExpenseOperationRepository.interface"
import {
  McpExpenseOperation,
  McpExpenseOperationStatus,
} from "../../domain/McpExpenseOperation"

export class GetMcpExpenseOperationStatus {
  constructor(
    private readonly operations: Pick<IMcpExpenseOperationRepository, "one">
  ) {}

  async execute(reference: McpGrantReference, operationId: string) {
    const operation = await this.operations.one({ operationId, ...reference })
    if (!operation) {
      throw new GenericException("Expense operation not found")
    }
    return expenseOperationStatus(operation)
  }
}

export function expenseOperationStatus(operation: McpExpenseOperation) {
  const data = operation.toPrimitives()
  return {
    operationId: data.operationId,
    status: operation.statusAt(new Date()),
    expiresAt: data.expiresAt.toISOString(),
    ...(data.status === McpExpenseOperationStatus.CONFIRMED
      ? {
          receipt: {
            financialRecordId: data.receipt.financialRecordId,
            confirmedAt: data.receipt.confirmedAt.toISOString(),
          },
        }
      : {}),
  }
}
