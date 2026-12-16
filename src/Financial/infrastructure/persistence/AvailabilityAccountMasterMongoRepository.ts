import type { IAvailabilityAccountMasterRepository } from "../../domain/interfaces"
import {
  AvailabilityAccountMaster,
  AvailabilityAccount,
  ConceptType,
  FinanceRecord,
  FinancialRecordStatus,
} from "../../domain"
import {
  MongoClientFactory,
  MongoTransaction,
  MongoRepository,
} from "@abejarano/ts-mongodb-criteria"
import { Logger } from "@/Shared/adapter"
import { DatabaseTransaction } from "@/Shared/adapter"
import { Collection } from "mongodb"
import IdentifyAvailabilityAccountMaster from "@/Financial/applications/helpers/MasterBalanceIdentifier"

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

  async applyMovement(params: {
    account: AvailabilityAccount
    amount: number
    operationType: "MONEY_IN" | "MONEY_OUT"
    period: { year: number; month: number }
    financialRecordId?: string
  }): Promise<void> {
    const collection = await this.collection()
    const availabilityAccountMasterId = IdentifyAvailabilityAccountMaster(
      params.account.getAvailabilityAccountId(),
      params.period
    )
    const update: Record<string, unknown> = {
      $setOnInsert: {
        availabilityAccountMasterId,
        month: params.period.month,
        year: params.period.year,
        availabilityAccount: {
          availabilityAccountId: params.account.getAvailabilityAccountId(),
          accountName: params.account.getAccountName(),
          symbol: params.account.getSymbol(),
        },
        churchId: params.account.getChurchId(),
      },
      $inc: {
        totalInput:
          params.operationType === "MONEY_IN" ? Number(params.amount) : 0,
        totalOutput:
          params.operationType === "MONEY_OUT" ? Number(params.amount) : 0,
      },
      $set: { updatedAt: new Date() },
    }
    if (params.financialRecordId) {
      update.$addToSet = {
        appliedFinancialRecordIds: params.financialRecordId,
      }
    }
    const filter = {
      availabilityAccountMasterId,
      ...(params.financialRecordId
        ? { appliedFinancialRecordIds: { $ne: params.financialRecordId } }
        : {}),
    }

    try {
      await collection.updateOne(filter, update, { upsert: true })
    } catch (error: any) {
      if (error?.code !== 11000) throw error

      const existing = await collection.findOne({ availabilityAccountMasterId })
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
    accountMaster: AvailabilityAccountMaster
  ): Promise<void> {
    const collection = await this.collection()

    await collection.updateOne(
      {
        availabilityAccountMasterId:
          accountMaster.getAvailabilityAccountMasterId(),
      },
      { $set: accountMaster.toPrimitives() },
      { upsert: true }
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
          status: {
            $in: [
              FinancialRecordStatus.CLEARED,
              FinancialRecordStatus.RECONCILED,
            ],
          },
          date: { $gte: startDate, $lt: endDate },
          availabilityAccount: { $exists: true },
          "financialConcept.affectsCashFlow": true,
          type: {
            $in: [
              ConceptType.INCOME,
              ConceptType.OUTGO,
              ConceptType.PURCHASE,
              ConceptType.REVERSAL,
            ],
          },
        },
      },
      {
        $project: {
          availabilityAccount: "$availabilityAccount",
          financialRecordId: 1,
          type: "$type",
          absAmount: { $abs: "$amount" },
        },
      },
      {
        $group: {
          _id: "$availabilityAccount.availabilityAccountId",
          availabilityAccount: { $first: "$availabilityAccount" },
          appliedFinancialRecordIds: { $addToSet: "$financialRecordId" },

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
          `No availability accounts found to rebuild for churchId=${churchId}, year=${year}, month=${month}`
        )
        return
      }

      const masterCollection = await this.collection()
      const deleteFilter: any = { churchId, year }
      if (month !== undefined) {
        deleteFilter.month = month
      }

      await masterCollection.deleteMany(deleteFilter, { session })

      const docsToInsert = aggregated.map((item) => ({
        availabilityAccountMasterId: `${month ?? 0}-${year}-${item.availabilityAccountId}`,
        availabilityAccount: item.availabilityAccount,
        churchId,
        month,
        year,
        totalInput: item.totalInput ?? 0,
        totalOutput: item.totalOutput ?? 0,
        appliedFinancialRecordIds: item.appliedFinancialRecordIds ?? [],
      }))

      if (docsToInsert.length > 0) {
        await masterCollection.insertMany(docsToInsert, { session })
      }

      this.logger.info(
        `Rebuilt availability_accounts_master with ${docsToInsert.length} docs for churchId=${churchId}, year=${year}, month=${month}`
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
      { unique: true, name: "idx_availability_account_master_unique" }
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
