import {
  MongoClientFactory,
  MongoRepository,
  MongoTransaction,
} from "@abejarano/ts-mongodb-criteria"
import {
  ConceptType,
  CostCenterMaster,
  FinanceRecord,
  FinancialRecordStatus,
} from "../../domain"
import type { ICostCenterMasterRepository } from "../../domain/interfaces"
import { Logger } from "@/Shared/adapter"
import { GenericException } from "@/Shared/domain"
import { Collection } from "mongodb"
import MasterBalanceIdentifier from "../../applications/helpers/MasterBalanceIdentifier"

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

  /**
   * El rebuild lee de `financial_records`, que no es la colección de este
   * agregado. Se resuelve con la misma conexión en lugar de reasignar el
   * nombre de la colección del repositorio.
   */
  private async financialRecordsCollection(): Promise<Collection> {
    const client = await MongoClientFactory.createClient()
    return client.db().collection(FinanceRecord.collectionName())
  }

  async incrementTotal(
    params: {
      churchId: string
      costCenterId: string
      costCenterName: string
      symbol: string
      amount: number
      operation?: "add" | "subtract"
      period: { year: number; month: number }
      lastMove: Date
    },
    transaction?: MongoTransaction
  ): Promise<void> {
    const collection = await this.collection()
    const session = MongoTransaction.sessionFor(transaction)
    const costCenterMasterId = `${MasterBalanceIdentifier(
      params.costCenterId,
      params.period
    )}-${params.symbol}`
    const delta =
      params.operation === "subtract" ? -params.amount : params.amount

    await collection.updateOne(
      { costCenterMasterId },
      {
        $inc: { total: delta },
        $set: { lastMove: params.lastMove },
        $setOnInsert: {
          churchId: params.churchId,
          costCenter: {
            costCenterId: params.costCenterId,
            costCenterName: params.costCenterName,
          },
          month: params.period.month,
          year: params.period.year,
          symbol: params.symbol,
        },
      },
      { upsert: true, ...(session ? { session } : {}) }
    )
  }

  async findById(
    costCenterMasterId: string,
    transaction?: MongoTransaction
  ): Promise<CostCenterMaster | undefined> {
    const collection = await this.collection()
    const session = MongoTransaction.sessionFor(transaction)
    const document = await collection.findOne(
      {
        costCenterMasterId,
      },
      session ? { session } : undefined
    )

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

  /**
   * Reconstrucción destructiva del periodo: debe ejecutarse con las escrituras
   * financieras pausadas para la iglesia/periodo (o con el mes cerrado). No
   * incorpora locks ni coordinación distribuida por diseño.
   */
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
          amount: { $abs: "$amount" },
          date: "$date",
          symbol: "$availabilityAccount.symbol",
        },
      },
      {
        $group: {
          _id: {
            costCenterId: "$costCenterId",
            symbol: "$symbol",
          },
          costCenter: { $first: "$costCenter" },
          symbol: { $first: "$symbol" },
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
        },
      },
    ]

    const aggregated = await financialRecordsCollection
      .aggregate(pipeline)
      .toArray()

    if (!aggregated.length) {
      this.logger.info(
        `No cost centers found to rebuild for churchId=${churchId}, year=${year}, month=${month}`
      )
      return
    }

    if (
      aggregated.some(
        (item) =>
          typeof item.symbol !== "string" || item.symbol.trim().length === 0
      )
    ) {
      throw new GenericException(
        "Cannot rebuild cost centers master: financial record without currency"
      )
    }

    // 2) Escribir en cost_centers_master
    const masterCollection = await this.collection()

    const deleteFilter: any = {
      churchId,
      month,
      year,
    }

    await masterCollection.deleteMany(deleteFilter)

    const docsToInsert = aggregated.map((item) => {
      const symbol = item.symbol
      const doc: any = {
        churchId,
        costCenter: {
          costCenterName: item.costCenter.name,
          costCenterId: item.costCenter.costCenterId,
        },

        costCenterMasterId: `${month ?? 0}-${year}-${item.costCenter.costCenterId}-${symbol}`,
        total: item.total ?? 0,
        lastMove: item.lastMove ?? new Date(),
        month,
        year,
        symbol,
      }

      return doc
    })

    if (docsToInsert.length > 0) {
      await masterCollection.insertMany(docsToInsert)
    }

    this.logger.info(
      `Rebuilt cost_centers_master with ${docsToInsert.length} docs for churchId=${churchId}, year=${year}, month=${month}`
    )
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
      {
        unique: true,
        name: "idx_cost_center_master_id_unique",
        partialFilterExpression: { costCenterMasterId: { $exists: true } },
      }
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
