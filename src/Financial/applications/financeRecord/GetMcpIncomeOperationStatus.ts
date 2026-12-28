import type { McpGrantReference } from "@/SecuritySystem/domain/McpGrant"
import { GenericException } from "@/Shared/domain"
import type { IMcpIncomeOperationRepository } from "../../domain/interfaces/McpIncomeOperationRepository.interface"
import { McpIncomeOperationStatus } from "../../domain/McpIncomeOperation"

export class GetMcpIncomeOperationStatus {
  constructor(private readonly operations: IMcpIncomeOperationRepository) {}

  async execute(reference: McpGrantReference, operationId: string) {
    const operation = await this.operations.one({ operationId, ...reference })
    if (!operation) {
      throw new GenericException("Income operation not found")
    }
    const data = operation.toPrimitives()
    return {
      operationId,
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
}
