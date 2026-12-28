import type { McpGrantReference } from "@/SecuritySystem/domain/McpGrant"
import { GenericException } from "@/Shared/domain"
import type { IMcpPurchaseOperationRepository } from "../domain/interfaces/McpPurchaseOperationRepository.interface"
import {
  McpPurchaseOperation,
  McpPurchaseOperationStatus,
} from "../domain/McpPurchaseOperation"

export class GetMcpPurchaseOperationStatus {
  constructor(
    private readonly operations: Pick<IMcpPurchaseOperationRepository, "one">
  ) {}

  async execute(reference: McpGrantReference, operationId: string) {
    const operation = await this.operations.one({ operationId, ...reference })
    if (!operation) {
      throw new GenericException("Purchase operation not found")
    }
    return purchaseOperationStatus(operation)
  }
}

export function purchaseOperationStatus(operation: McpPurchaseOperation) {
  const data = operation.toPrimitives()
  return {
    operationId: data.operationId,
    status: operation.statusAt(new Date()),
    expiresAt: data.expiresAt.toISOString(),
    ...(data.status === McpPurchaseOperationStatus.CONFIRMED
      ? {
          receipt: {
            purchaseId: data.receipt.purchaseId,
            confirmedAt: data.receipt.confirmedAt.toISOString(),
          },
        }
      : {}),
  }
}
