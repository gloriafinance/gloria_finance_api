import {
  AvailabilityAccountMongoRepository,
  FinancialConfigurationMongoRepository,
} from "@/FinanceConfig/infrastructure/presistence"

type objectCache = {
  id: string
  name: string
}
//cache de cuentas disponibles y centros de costos para telegram
const availableAccountsCache: Map<string, objectCache[]> = new Map()
const costsCenterCache: Map<string, objectCache[]> = new Map()

async function availableAccounts(churchId: string): Promise<string[]> {
  if (availableAccountsCache.has(churchId)) {
    const accounts = availableAccountsCache.get(churchId)!
    return accounts.map((account) => account.name)
  }

  const accounts = await AvailabilityAccountMongoRepository.getInstance().many({
    churchId,
  })

  availableAccountsCache.set(
    churchId,
    accounts.map((account) => ({
      id: account.getAvailabilityAccountId(),
      name: account.getAccountName(),
    }))
  )

  return accounts.map((account) => account.getAccountName())
}

async function costsCenter(churchId: string): Promise<string[]> {
  if (costsCenterCache.has(churchId)) {
    const costs = costsCenterCache.get(churchId)!
    return costs.map((cost) => cost.name)
  }

  const costs =
    await FinancialConfigurationMongoRepository.getInstance().searchCenterCostsByChurchId(
      churchId
    )

  costsCenterCache.set(
    churchId,
    costs.map((cost) => ({
      id: cost.getCostCenterId(),
      name: cost.getCostCenterName(),
    }))
  )

  return costs.map((cost) => cost.getCostCenterName())
}
