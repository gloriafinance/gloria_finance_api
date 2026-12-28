import type { McpGrantReference } from "@/SecuritySystem/domain/McpGrant"
import { GenericException } from "@/Shared/domain"
import type { IMcpIncomeOperationRepository } from "../../domain/interfaces/McpIncomeOperationRepository.interface"
import { McpIncomeOperation, McpIncomeOperationStatus } from "../../domain/McpIncomeOperation"

export class GetMcpIncomeOperationStatus {
  constructor(private readonly operations: Pick<IMcpIncomeOperationRepository, "one">) {}

  async execute(reference: McpGrantReference, operationId: string) {
    const operation = await this.operations.one({ operationId, ...reference })
    if (!operation) {
      throw new GenericException("Income operation not found")
    }
    return incomeOperationStatus(operation)
  }
}

export function incomeOperationStatus(operation: McpIncomeOperation) {
    const data = operation.toPrimitives()
    return {
      operationId: data.operationId,
      status: operation.statusAt(new Date()),
      expiresAt: data.expiresAt.toISOString(),
      ...(data.status === McpIncomeOperationStatus.CONFIRMED
        ? {
            receipt: {
              financialRecordId: data.receipt.financialRecordId,
              confirmedAt: data.receipt.confirmedAt.toISOString(),
            },
          }
        : {}),
    }
}
