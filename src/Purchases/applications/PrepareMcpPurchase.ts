import {
  AccountType,
  ConceptType,
  type IAvailabilityAccountRepository,
  type IFinancialConceptRepository,
  type IFinancialConfigurationRepository,
} from "@/FinanceConfig/domain"
import type { FinancialMonthValidator } from "@/ConsolidatedFinancial/applications"
import type { McpGrantReference } from "@/SecuritySystem/domain/McpGrant"
import { GenericException } from "@/Shared/domain"
import { Logger } from "@/Shared/adapter"
import {
  McpPurchaseOperation,
  type McpPurchaseSelection,
} from "../domain/McpPurchaseOperation"
import type { IMcpPurchaseOperationRepository } from "../domain/interfaces/McpPurchaseOperationRepository.interface"

export type PrepareMcpPurchaseRequest = Omit<
  McpPurchaseSelection,
  "accountName" | "accountType" | "financialConceptName" | "costCenterName"
>

export class PrepareMcpPurchase {
  private logger = Logger(PrepareMcpPurchase.name)
  constructor(
    private accounts: IAvailabilityAccountRepository,
    private concepts: IFinancialConceptRepository,
    private configuration: IFinancialConfigurationRepository,
    private financialMonth: FinancialMonthValidator,
    private operations: Pick<IMcpPurchaseOperationRepository, "create">
  ) {}

  async execute(
    reference: McpGrantReference,
    request: PrepareMcpPurchaseRequest
  ) {
    const now = new Date()
    if (request.purchaseDate > new Date(now.toISOString().slice(0, 10)))
      throw new GenericException("Paid purchase cannot have a future date")
    const { churchId } = reference
    const [account, concept, costCenter] = await Promise.all([
      this.accounts.one({
        churchId,
        active: true,
        availabilityAccountId: request.availabilityAccountId,
      }),
      this.concepts.one({
        churchId,
        active: true,
        type: ConceptType.PURCHASE,
        financialConceptId: request.financialConceptId,
      }),
      this.configuration.findCostCenterByCostCenterId(
        request.costCenterId,
        churchId
      ),
    ])
    if (
      !account ||
      account.getType() === AccountType.INVESTMENT ||
      !concept ||
      !costCenter ||
      costCenter.toPrimitives().active !== true ||
      account.getSymbol() !== request.symbol
    )
      throw new GenericException("Purchase selection unavailable")
    await this.financialMonth.validate({
      churchId,
      year: request.purchaseDate.getUTCFullYear(),
      month: request.purchaseDate.getUTCMonth() + 1,
    })
    const operation = McpPurchaseOperation.create(
      reference,
      {
        ...request,
        accountName: account.getAccountName(),
        accountType: account.getType(),
        financialConceptName: concept.getName(),
        costCenterName: costCenter.getCostCenterName(),
        symbol: account.getSymbol(),
      },
      now
    )
    await this.operations.create(operation)
    this.logger.info("Purchase operation prepared", {
      churchId,
      operationId: operation.toPrimitives().operationId,
    })
    return operation
  }
}
