import {
  MongoClientFactory,
  MongoTransaction,
  MongoRepository,
} from "@abejarano/ts-mongodb-criteria"
import {
  ConceptType,
  CostCenter,
  CostCenterMaster,
  FinanceRecord,
  FinancialRecordStatus,
} from "../../domain"
import MasterBalanceIdentifier from "@/Financial/applications/helpers/MasterBalanceIdentifier"
import type { ICostCenterMasterRepository } from "../../domain/interfaces"
import { Logger } from "@/Shared/adapter"
import { DatabaseTransaction } from "@/Shared/adapter"
import { Collection } from "mongodb"

export class CostCenterMasterMongoRepository
  extends MongoRepository<CostCenterMaster>
  implements ICostCenterMasterRepository
{
  private static instance: CostCenterMasterMongoRepository
  private logger = Logger(CostCenterMasterMongoRepository.name)

  private constructor() {
    super(CostCenterMaster)
  }

  static getInstance(): CostCenterMasterMongoRepository {
    if (!this.instance) {
      this.instance = new CostCenterMasterMongoRepository()
    }

    return this.instance
  }

  async applyMovement(params: {
    costCenter: CostCenter
    availabilityAccount: {
      availabilityAccountId: string
      accountName: string
      accountType: string
      symbol: string
    }
    churchId: string
    costCenterId: string
    amount: number
    operation?: "add" | "subtract"
    period: { year: number; month: number }
    financialRecordId?: string
  }): Promise<void> {
    const collection = await this.collection()
    const costCenterMasterId = `${MasterBalanceIdentifier(
      params.costCenterId,
      params.period
    )}-${params.availabilityAccount.symbol}`
    const update: Record<string, unknown> = {
      $setOnInsert: {
        costCenterMasterId,
        churchId: params.churchId,
        costCenter: {
          costCenterId: params.costCenter.getCostCenterId(),
          costCenterName: params.costCenter.getCostCenterName(),
        },
        month: params.period.month,
        year: params.period.year,
        symbol: params.availabilityAccount.symbol,
      },
      $inc: {
        total:
          params.operation === "subtract"
            ? -Number(params.amount)
            : Number(params.amount),
      },
      $set: { lastMove: new Date() },
    }
    if (params.financialRecordId) {
      update.$addToSet = {
        appliedFinancialRecordIds: params.financialRecordId,
      }
    }
    const filter = {
      costCenterMasterId,
      ...(params.financialRecordId
        ? { appliedFinancialRecordIds: { $ne: params.financialRecordId } }
        : {}),
    }

    try {
      await collection.updateOne(filter, update, { upsert: true })
    } catch (error: any) {
      if (error?.code !== 11000) throw error

      const existing = await collection.findOne({ costCenterMasterId })
      if (
        existing?.appliedFinancialRecordIds?.includes(params.financialRecordId)
      ) {
        return
      }

      await collection.updateOne(filter, update)
    }
  }

  /**
   * El rebuild lee de `financial_records`, que no es la colección de este
   * agregado. Se resuelve con la misma conexión en lugar de reasignar el
   * nombre de la colección del repositorio.
   */
  private async financialRecordsCollection(): Promise<Collection> {
    const client = await MongoClientFactory.createClient()
    return client.db().collection(FinanceRecord.collectionName())
  }

  async findById(
    costCenterMasterId: string
  ): Promise<CostCenterMaster | undefined> {
    const collection = await this.collection()
    const document = await collection.findOne({
      costCenterMasterId,
    })

    return document
      ? CostCenterMaster.fromPrimitives({
          ...document,
          id: document._id,
        })
      : undefined
  }

  async search(
    churchId: string,
    month: number,
    year: number
  ): Promise<CostCenterMaster[]> {
    const collection = await this.collection()
    const documents = await collection
      .find({
        churchId,
        month,
        year,
      })
      .toArray()

    return documents.map((document) =>
      CostCenterMaster.fromPrimitives({
        ...document,
        id: document._id,
      })
    )
  }

  async rebuildCostCentersMaster(filter: {
    churchId: string
    year: number
    month: number
  }): Promise<void> {
    this.logger.info(
      `Rebuilding cost_centers_master from financial_records with params: ${JSON.stringify(
        filter
      )}`
    )

    const { churchId, year, month } = filter

    // 1) Fuente: financial_records
    const financialRecordsCollection = await this.financialRecordsCollection()

    const startDate = month
      ? new Date(Date.UTC(year, month - 1, 1))
      : new Date(Date.UTC(year, 0, 1))
    const endDate = month
      ? new Date(Date.UTC(year, month, 1))
      : new Date(Date.UTC(year + 1, 0, 1))

    const pipeline = [
      {
        $match: {
          churchId,
          date: { $gte: startDate, $lt: endDate },
          status: {
            $in: [
              FinancialRecordStatus.CLEARED,
              FinancialRecordStatus.RECONCILED,
            ],
          },
          costCenter: { $exists: true },
          "availabilityAccount.symbol": { $exists: true },
          $or: [
            { "financialConcept.affectsResult": true },
            { "financialConcept.affectsBalance": true }, // inclui movimentos patrimoniais/balance
          ],
          type: { $in: [ConceptType.OUTGO, ConceptType.PURCHASE] },
        },
      },
      {
        $project: {
          costCenter: "$costCenter",
          costCenterId: "$costCenter.costCenterId",
          symbol: "$availabilityAccount.symbol",
          amount: { $abs: "$amount" },
          date: "$date",
          financialRecordId: 1,
        },
      },
      {
        $group: {
          _id: { costCenterId: "$costCenterId", symbol: "$symbol" },
          costCenter: { $first: "$costCenter" },
          appliedFinancialRecordIds: { $addToSet: "$financialRecordId" },
          total: { $sum: "$amount" },
          lastMove: { $max: "$date" },
        },
      },
      {
        $project: {
          _id: 0,
          costCenterId: "$_id.costCenterId",
          symbol: "$_id.symbol",
          costCenter: 1,
          total: 1,
          lastMove: 1,
          appliedFinancialRecordIds: {
            $filter: {
              input: "$appliedFinancialRecordIds",
              as: "financialRecordId",
              cond: { $ne: ["$$financialRecordId", null] },
            },
          },
        },
      },
    ]

    await DatabaseTransaction.run(async (transaction) => {
      const session = MongoTransaction.sessionFor(transaction)
      const aggregated = await financialRecordsCollection
        .aggregate(pipeline, { session })
        .toArray()

      if (!aggregated.length) {
        this.logger.info(
          `No cost centers found to rebuild for churchId=${churchId}, year=${year}, month=${month}`
        )
        return
      }

      const masterCollection = await this.collection()
      const deleteFilter: any = { churchId, month, year }
      await masterCollection.deleteMany(deleteFilter, { session })

      const docsToInsert = aggregated.map((item) => ({
        churchId,
        costCenter: {
          costCenterName: item.costCenter.name,
          costCenterId: item.costCenter.costCenterId,
        },
        costCenterMasterId: `${month ?? 0}-${year}-${item.costCenter.costCenterId}-${item.symbol}`,
        total: item.total ?? 0,
        lastMove: item.lastMove ?? new Date(),
        symbol: item.symbol,
        month,
        year,
        appliedFinancialRecordIds: item.appliedFinancialRecordIds ?? [],
      }))

      if (docsToInsert.length > 0) {
        await masterCollection.insertMany(docsToInsert, { session })
      }

      this.logger.info(
        `Rebuilt cost_centers_master with ${docsToInsert.length} docs for churchId=${churchId}, year=${year}, month=${month}`
      )
    })
  }

  async fetchCostCenters(filter: {
    churchId: string
    year: number
    month?: number
  }): Promise<CostCenterMaster[]> {
    this.logger.info(`Fetch costs center params: ${JSON.stringify(filter)}`)

    const { churchId, year, month } = filter

    const collection = await this.collection()

    const mustConditions = [
      { text: { query: churchId, path: "churchId" } },
      { equals: { value: Number(year), path: "year" } },
    ]

    if (month !== undefined) {
      mustConditions.push({ equals: { value: Number(month), path: "month" } })
    }

    const result = await collection
      .aggregate([
        {
          $search: {
            index: "costCentersMasterIndex",
            compound: {
              must: mustConditions,
            },
          },
        },
      ])
      .toArray()

    return result.map((r) => CostCenterMaster.fromPrimitives(r))
  }

  protected async ensureIndexes(collection: Collection): Promise<void> {
    await collection.createIndex(
      { costCenterMasterId: 1 },
      { unique: true, name: "idx_cost_center_master_unique" }
    )

    await collection.createSearchIndex({
      name: "costCentersMasterIndex",
      definition: {
        mappings: {
          dynamic: false,
          fields: {
            churchId: {
              type: "string",
            },
            month: {
              type: "number",
            },
            year: {
              type: "number",
            },
          },
        },
      },
    })
  }
}
