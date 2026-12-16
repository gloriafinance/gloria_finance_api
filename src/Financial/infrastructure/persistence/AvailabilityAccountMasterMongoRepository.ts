import type { IAvailabilityAccountMasterRepository } from "../../domain/interfaces"
import {
  AvailabilityAccountMaster,
  ConceptType,
  FinanceRecord,
  FinancialRecordStatus,
} from "../../domain"
import {
  MongoClientFactory,
  MongoRepository,
  MongoTransaction,
} from "@abejarano/ts-mongodb-criteria"
import { DatabaseTransaction, Logger } from "@/Shared/adapter"
import { Collection } from "mongodb"
import IdentifyAvailabilityAccountMaster from "../../applications/helpers/MasterBalanceIdentifier"
import { accountingPeriodAggregationFields } from "../../applications/helpers/FinancialAccountingPeriod"

export class AvailabilityAccountMasterMongoRepository
  extends MongoRepository<AvailabilityAccountMaster>
  implements IAvailabilityAccountMasterRepository
{
  private static instance: AvailabilityAccountMasterMongoRepository
  private logger = Logger(AvailabilityAccountMasterMongoRepository.name)

  private constructor() {
    super(AvailabilityAccountMaster)
  }

  static getInstance(): AvailabilityAccountMasterMongoRepository {
    if (!AvailabilityAccountMasterMongoRepository.instance) {
      AvailabilityAccountMasterMongoRepository.instance =
        new AvailabilityAccountMasterMongoRepository()
    }
    return AvailabilityAccountMasterMongoRepository.instance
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
    availabilityAccountMasterId: string
  ): Promise<AvailabilityAccountMaster | undefined> {
    const collection = await this.collection()
    const document = await collection.findOne({
      availabilityAccountMasterId,
    })
    return document
      ? AvailabilityAccountMaster.fromPrimitives({
          ...document,
          id: document._id,
        })
      : undefined
  }

  override async upsert(
    accountMaster: AvailabilityAccountMaster,
    transaction?: MongoTransaction
  ): Promise<void> {
    const collection = await this.collection()
    const session = MongoTransaction.sessionFor(transaction)

    await collection.updateOne(
      {
        availabilityAccountMasterId:
          accountMaster.getAvailabilityAccountMasterId(),
      },
      { $set: accountMaster.toPrimitives() },
      { upsert: true, ...(session ? { session } : {}) }
    )
  }

  async incrementMovement(
    params: {
      availabilityAccountId: string
      churchId: string
      accountName: string
      symbol: string
      amount: number
      operationType: "MONEY_IN" | "MONEY_OUT"
      period: { year: number; month: number }
      updatedAt: Date
    },
    transaction?: MongoTransaction
  ): Promise<void> {
    const collection = await this.collection()
    const session = MongoTransaction.sessionFor(transaction)
    const availabilityAccountMasterId = IdentifyAvailabilityAccountMaster(
      params.availabilityAccountId,
      params.period
    )
    const isInput = params.operationType === "MONEY_IN"
    const incrementField = isInput ? "totalInput" : "totalOutput"
    const zeroField = isInput ? "totalOutput" : "totalInput"

    await collection.updateOne(
      { availabilityAccountMasterId },
      {
        $inc: { [incrementField]: params.amount },
        $set: { updatedAt: params.updatedAt },
        $setOnInsert: {
          availabilityAccount: {
            availabilityAccountId: params.availabilityAccountId,
            accountName: params.accountName,
            symbol: params.symbol,
          },
          churchId: params.churchId,
          month: params.period.month,
          year: params.period.year,
          [zeroField]: 0,
        },
      },
      { upsert: true, ...(session ? { session } : {}) }
    )
  }

  async search(
    churchId: string,
    month: number,
    year: number
  ): Promise<AvailabilityAccountMaster[] | undefined> {
    const collection = await this.collection()

    const documents = await collection
      .aggregate([
        {
          $search: {
            index: "availabilityAccountMasterIndex",
            compound: {
              must: [
                { text: { query: churchId, path: "churchId" } },
                { equals: { value: month, path: "month" } },
                { equals: { value: year, path: "year" } },
              ],
            },
          },
        },
      ])
      .toArray()

    if (!documents) {
      return undefined
    }

    return documents.map((document) =>
      AvailabilityAccountMaster.fromPrimitives({
        ...document,
        id: document._id,
      })
    )
  }

  /**
   * Reconstrucción transaccional del periodo: relee y agrega dentro de la
   * misma transacción que escribe los maestros. El mecanismo nativo de
   * reintentos de `withTransaction` repite la reconstrucción completa ante
   * conflictos transitorios con operaciones financieras concurrentes.
   */
  async rebuildAvailabilityAccountsMaster(filter: {
    churchId: string
    year: number
    month: number
  }): Promise<void> {
    this.logger.info(
      `Rebuilding availability_accounts_master from financial_records with params: ${JSON.stringify(
        filter
      )}`
    )

    const { churchId, year, month } = filter

    // 1) Fuente: financial_records
    const financialRecordsCollection = await this.financialRecordsCollection()
    const masterCollection = await this.collection()

    const pipeline = [
      {
        $match: {
          churchId,
          status: {
            $in: [
              FinancialRecordStatus.CLEARED,
              FinancialRecordStatus.RECONCILED,
            ],
          },
          availabilityAccount: { $exists: true },
          "financialConcept.affectsCashFlow": true,
        },
      },
      {
        $addFields: accountingPeriodAggregationFields(),
      },
      {
        $match: {
          accountingYear: year,
          ...(month !== undefined ? { accountingMonth: month } : {}),
        },
      },
      {
        $project: {
          availabilityAccount: "$availabilityAccount",
          type: "$type",
          absAmount: { $abs: "$amount" },
        },
      },
      {
        $group: {
          _id: "$availabilityAccount.availabilityAccountId",
          availabilityAccount: { $first: "$availabilityAccount" },

          income: {
            $sum: {
              $cond: [{ $eq: ["$type", ConceptType.INCOME] }, "$absAmount", 0],
            },
          },
          reversal: {
            $sum: {
              $cond: [
                { $eq: ["$type", ConceptType.REVERSAL] },
                "$absAmount",
                0,
              ],
            },
          },
          totalOutput: {
            $sum: {
              $cond: [
                {
                  $in: ["$type", [ConceptType.OUTGO, ConceptType.PURCHASE]],
                },
                "$absAmount",
                0,
              ],
            },
          },
        },
      },
      {
        $project: {
          _id: 0,
          availabilityAccount: 1,
          availabilityAccountId: "$availabilityAccount.availabilityAccountId",
          totalInput: { $subtract: ["$income", "$reversal"] },
          totalOutput: 1,
        },
      },
    ]

    await DatabaseTransaction.run(async (transaction) => {
      const session = MongoTransaction.sessionFor(transaction)!
      const aggregated = await financialRecordsCollection
        .aggregate(pipeline, { session })
        .toArray()

      const docs = aggregated.map((item) => ({
        availabilityAccountMasterId: `${month ?? 0}-${year}-${item.availabilityAccountId}`,
        availabilityAccount: item.availabilityAccount,
        churchId,
        month,
        year,
        totalInput: item.totalInput ?? 0,
        totalOutput: item.totalOutput ?? 0,
      }))

      for (const doc of docs) {
        await masterCollection.updateOne(
          {
            availabilityAccountMasterId: doc.availabilityAccountMasterId,
          },
          {
            $set: {
              availabilityAccount: doc.availabilityAccount,
              churchId: doc.churchId,
              month: doc.month,
              year: doc.year,
              totalInput: doc.totalInput,
              totalOutput: doc.totalOutput,
            },
          },
          { upsert: true, session }
        )
      }

      const deleteFilter: any = {
        churchId,
        year,
      }
      if (month !== undefined) {
        deleteFilter.month = month
      }
      if (docs.length > 0) {
        deleteFilter.availabilityAccountMasterId = {
          $nin: docs.map((doc) => doc.availabilityAccountMasterId),
        }
      }
      await masterCollection.deleteMany(deleteFilter, { session })

      this.logger.info(
        `Rebuilt availability_accounts_master with ${docs.length} docs for churchId=${churchId}, year=${year}, month=${month}`
      )
    })
  }

  async fetchAvailableAccounts(filter: {
    churchId: string
    year: number
    month?: number
  }): Promise<AvailabilityAccountMaster[]> {
    this.logger.info(
      `Fetch available accounts params: ${JSON.stringify(filter)}`
    )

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
            index: "availabilityAccountMasterIndex",
            compound: {
              must: mustConditions,
            },
          },
        },
      ])
      .toArray()

    return result.map((r) => AvailabilityAccountMaster.fromPrimitives(r))
  }

  protected async ensureIndexes(collection: Collection): Promise<void> {
    await collection.createIndex(
      { availabilityAccountMasterId: 1 },
      {
        unique: true,
        name: "idx_availability_account_master_id_unique",
        partialFilterExpression: {
          availabilityAccountMasterId: { $exists: true },
        },
      }
    )
    await collection.createSearchIndex({
      name: "availabilityAccountMasterIndex",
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
