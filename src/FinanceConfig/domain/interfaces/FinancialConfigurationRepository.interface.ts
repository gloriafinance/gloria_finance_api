import { CostCenter } from "../CostCenter"
import { FinancialConcept } from "@/Financial/domain"
import type { MongoTransaction } from "@abejarano/ts-mongodb-criteria"

export interface IFinancialConfigurationRepository {
  findCostCenterByCostCenterId(
    costCenterId: string,
    churchId: string,
    transaction?: MongoTransaction
  ): Promise<CostCenter | undefined>

  upsertCostCenter(costCenter: CostCenter): Promise<void>

  upsertFinancialConcept(concept: FinancialConcept): Promise<void>

  searchCenterCostsByChurchId(churchId: string): Promise<CostCenter[]>
}
