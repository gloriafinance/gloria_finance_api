import { requireFinancialCurrencySymbol } from "@/Financial/domain/FinancialCurrencySymbol"
import { FinanceRecord } from "@/Financial/domain/FinanceRecord"
import type { IFinancialRecordRepository } from "../../domain/interfaces"
import { ConceptType } from "@/FinanceConfig/domain/enums/ConcepType.enum"
import { FinancialRecordStatus } from "@/Financial/domain/enums/FinancialRecordType.enum"
import { StatementCategory } from "@/Financial/domain/enums/StatementCategory.enum"
import type { StatementCategorySummary } from "@/Financial/domain/types/StatementCategorySummary.type"
import {
  MongoRepository,
  MongoCriteriaConverter,
  MongoTransaction,
  type Criteria,
  type MongoReadOptions,
  type Paginate,
} from "@abejarano/ts-mongodb-criteria"
import { Collection } from "mongodb"
import { GenericException } from "@/Shared/domain"

const REALIZED_STATUSES = [
  FinancialRecordStatus.CLEARED,
  FinancialRecordStatus.RECONCILED,
]
const INCOME_STATEMENT_INDEX = "idx_financial_records_income_statement"

export class FinanceRecordMongoRepository
  extends MongoRepository<FinanceRecord>
  implements IFinancialRecordRepository
{
  private static instance: FinanceRecordMongoRepository

  private constructor() {
    super(FinanceRecord)
  }

  static getInstance(): FinanceRecordMongoRepository {
    if (!FinanceRecordMongoRepository.instance) {
      FinanceRecordMongoRepository.instance = new FinanceRecordMongoRepository()
    }
    return FinanceRecordMongoRepository.instance
  }

  // Criteria 2.3.0 exposes the converter but not the private query/pagination
  // hooks or an exact scalar operator. All three list consumers supply the
  // tenant EQUAL filter; none uses joins/relations (FinanceRecord has none).
  // Apply one shared exact filter to the existing page read and its count.
  override async list(
    criteria: Criteria,
    options?: MongoReadOptions
  ): Promise<Paginate<FinanceRecord>> {
    const query = new MongoCriteriaConverter().convert(criteria)
    const tenant: unknown =
      "churchId" in query.filter ? query.filter.churchId : undefined
    if (
      typeof tenant !== "object" ||
      tenant === null ||
      Object.keys(tenant).length !== 1 ||
      !("$eq" in tenant) ||
      typeof tenant.$eq !== "string" ||
      !tenant.$eq ||
      tenant.$eq.trim() !== tenant.$eq ||
      Object.hasOwn(query.filter, "$expr")
    ) {
      throw new GenericException(
        "A church is required to list financial records"
      )
    }
    if (options?.relations?.length || options?.joins?.length) {
      throw new GenericException(
        "Financial record list does not support relations or joins"
      )
    }

    const filter = {
      ...query.filter,
      $expr: { $eq: ["$churchId", { $literal: tenant.$eq }] },
    }
    const collection = await this.collection()
    const session = MongoTransaction.sessionFor(options?.transaction)
    const readOptions = session ? { session } : undefined
    const documents = await collection
      .find(filter, readOptions)
      .sort(query.sort)
      .skip(query.skip)
      .limit(query.limit)
      .toArray()
    const results = documents.map(({ _id, ...primitives }) => {
      const record = FinanceRecord.fromPrimitives(primitives)
      record.assignId(_id.toString())
      return record
    })
    const count = await collection.countDocuments(filter, readOptions)
    const nextPag =
      results.length > 0 &&
      query.limit > 0 &&
      criteria.currentPage * query.limit < count
        ? Number(criteria.currentPage) + 1
        : null
    return { results, count, nextPag }
  }

  async deleteByFinancialRecordId(financialRecordId: string): Promise<void> {
    const collection = await this.collection()
    await collection.deleteOne({ financialRecordId })
  }

  async countRecurringPaymentRecords(
    recurringPaymentId: string,
    competence: string
  ): Promise<number> {
    const collection = await this.collection()
    return await collection.countDocuments({
      recurringPaymentId,
      recurringCompetence: competence,
    })
  }

  async findRecurringPayment(
    recurringPaymentId: string,
    competence: string
  ): Promise<FinanceRecord | undefined> {
    const collection = await this.collection()
    // A voided record no longer settles the competence, so it must not block
    // paying that competence again.
    const document = await collection.findOne({
      recurringPaymentId,
      recurringCompetence: competence,
      status: { $ne: FinancialRecordStatus.VOID },
    })
    return document ? FinanceRecord.fromPrimitives(document) : undefined
  }

  async listRecurringPaymentsForChurch(
    churchId: string,
    competence: string
  ): Promise<FinanceRecord[]> {
    const collection = await this.collection()
    const documents = await collection
      .find(
        { churchId, recurringCompetence: competence },
        {
          projection: {
            _id: 1,
            financialRecordId: 1,
            financialConcept: 1,
            churchId: 1,
            amount: 1,
            date: 1,
            type: 1,
            availabilityAccount: 1,
            voucher: 1,
            description: 1,
            costCenter: 1,
            status: 1,
            createdAt: 1,
            updatedAt: 1,
            source: 1,
            createdBy: 1,
            reference: 1,
            recurringPaymentId: 1,
            recurringCompetence: 1,
            bankingExternalReference: 1,
          },
        }
      )
      .toArray()
    return documents.map((document) => FinanceRecord.fromPrimitives(document))
  }

  // async findByBankingExternalReference(
  //   reference: string
  // ): Promise<FinanceRecord | undefined> {
  //   const collection = await this.collection()
  //   const document = await collection.findOne({
  //     bankingExternalReference: reference,
  //   })
  //   return document ? FinanceRecord.fromPrimitives(document) : undefined
  // }

  async titheList(filter: object): Promise<{
    records: {
      amount: number
      date: Date
      availabilityAccountName: string
      availabilityAccountType: string
      symbol: string
    }[]
  }> {
    const filters = {
      ...filter,
      status: { $in: REALIZED_STATUSES },
    }

    const collection = await this.collection()

    const result = await collection
      .aggregate([
        {
          $match: filters,
        },
        {
          $group: {
            _id: null,
            records: {
              $push: {
                description: "$description",
                amount: "$amount",
                date: "$date",
                availabilityAccountName: "$availabilityAccount.accountName",
                availabilityAccountType: "$availabilityAccount.accountType",
                symbol: "$availabilityAccount.symbol",
              },
            },
          },
        },
      ])
      .toArray()

    if (result.length === 0) {
      return { records: [] }
    }

    return {
      records: result[0]!.records,
    }
  }

  async fetchStatementCategories(filter: {
    churchId: string
    year: number
    month?: number
  }): Promise<StatementCategorySummary[]> {
    const { churchId, year, month } = filter

    const collection = await this.collection()

    const startDate = month
      ? new Date(Date.UTC(year, month - 1, 1))
      : new Date(Date.UTC(year, 0, 1))
    const endDate = month
      ? new Date(Date.UTC(year, month, 1))
      : new Date(Date.UTC(year + 1, 0, 1))

    const matchFilter: Record<string, unknown> = {
      churchId,
      date: {
        $gte: startDate,
        $lt: endDate,
      },
      status: { $in: REALIZED_STATUSES },
      $or: [
        { "financialConcept.affectsResult": true },
        { "financialConcept.affectsBalance": true }, // incluye movimientos patrimoniales/balance
      ],
      // Keep the indexed predicates above, then require scalar membership.
      // Mongo's ordinary equality/IN also match arrays, which cannot establish
      // an exact tenant, realized status or execution date.
      $expr: {
        $and: [
          { $eq: ["$churchId", { $literal: churchId }] },
          { $in: ["$status", REALIZED_STATUSES] },
          { $eq: [{ $type: "$date" }, "date"] },
          {
            $or: [
              { $eq: ["$financialConcept.affectsResult", true] },
              { $eq: ["$financialConcept.affectsBalance", true] },
            ],
          },
        ],
      },
    }

    const result = await collection
      .aggregate(
        [
          {
            $match: matchFilter,
          },
          {
            $project: {
              category: "$financialConcept.statementCategory",
              type: "$type",
              // The domain stores JS numbers (BSON int/double), and only
              // safe legacy longs can be represented exactly in that contract.
              // Guard before $abs: null/missing otherwise disappears in $sum.
              amount: {
                $cond: [
                  {
                    $switch: {
                      branches: [
                        {
                          case: { $eq: [{ $type: "$amount" }, "long"] },
                          then: {
                            $and: [
                              { $gte: ["$amount", -Number.MAX_SAFE_INTEGER] },
                              { $lte: ["$amount", Number.MAX_SAFE_INTEGER] },
                            ],
                          },
                        },
                        {
                          case: {
                            $in: [{ $type: "$amount" }, ["int", "double"]],
                          },
                          then: {
                            $not: [
                              { $in: ["$amount", [NaN, Infinity, -Infinity]] },
                            ],
                          },
                        },
                      ],
                      default: false,
                    },
                  },
                  { $abs: "$amount" },
                  null,
                ],
              },
              symbol: "$availabilityAccount.symbol",
            },
          },
          {
            $group: {
              _id: {
                category: "$category",
                symbol: "$symbol",
              },
              invalidAmounts: {
                $sum: { $cond: [{ $eq: ["$amount", null] }, 1, 0] },
              },
              income: {
                $sum: {
                  $cond: [{ $eq: ["$type", ConceptType.INCOME] }, "$amount", 0],
                },
              },
              expenses: {
                $sum: {
                  $cond: [
                    {
                      $in: ["$type", [ConceptType.OUTGO, ConceptType.PURCHASE]],
                    },
                    "$amount",
                    0,
                  ],
                },
              },
              reversal: {
                $sum: {
                  $cond: [
                    { $eq: ["$type", ConceptType.REVERSAL] },
                    "$amount",
                    0,
                  ],
                },
              },
            },
          },
          {
            $project: {
              _id: 0,
              category: "$_id.category",
              symbol: "$_id.symbol",
              invalidAmounts: 1,
              income: 1,
              expenses: 1,
              reversal: 1,
            },
          },
        ],
        {
          hint: INCOME_STATEMENT_INDEX,
          allowDiskUse: true,
        }
      )
      .toArray()

    if (
      result.some(
        (item) =>
          item.invalidAmounts !== 0 ||
          !Number.isFinite(item.income) ||
          !Number.isFinite(item.expenses) ||
          !Number.isFinite(item.reversal)
      )
    ) {
      throw new GenericException("Invalid financial amount in statement")
    }

    return result.map((item) => ({
      category: item.category as StatementCategory,
      income: item.income,
      expenses: item.expenses,
      reversal: item.reversal,
      symbol: requireFinancialCurrencySymbol(item.symbol),
    }))
  }

  protected async ensureIndexes(collection: Collection): Promise<void> {
    await collection.createIndex(
      { financialRecordId: 1 },
      {
        unique: true,
        background: true,
        name: "idx_financialRecordId",
      }
    )

    await collection.createIndex(
      { recurringPaymentId: 1, recurringCompetence: 1 },
      {
        unique: true,
        name: "idx_financial_record_recurring_competence_unique",
        partialFilterExpression: {
          recurringPaymentId: { $exists: true },
          recurringCompetence: { $exists: true },
          // MongoDB allows only equality, $exists, ranges, $in, $and, $or, ...
          // in a partial filter, so voided records are excluded by enumerating
          // the statuses that do settle a competence rather than with $ne.
          status: {
            $in: [
              FinancialRecordStatus.PENDING,
              FinancialRecordStatus.CLEARED,
              FinancialRecordStatus.RECONCILED,
            ],
          },
        },
      }
    )
    await collection.createIndex(
      { churchId: 1, recurringCompetence: 1 },
      { name: "idx_financial_records_recurring_by_church_competence" }
    )

    await collection.createIndex(
      { churchId: 1, bankingExternalReference: 1 },
      {
        name: "idx_financial_records_banking_reference",
        partialFilterExpression: {
          bankingExternalReference: { $exists: true },
        },
      }
    )

    await collection.createIndex(
      {
        churchId: 1,
        date: 1,
        status: 1,
        type: 1,
      },
      { background: true, name: "idx_full_record_scan" }
    )

    await collection.createIndex(
      {
        churchId: 1,
        date: 1,
        status: 1,
        "availabilityAccount.availabilityAccountId": 1,
        type: 1,
      },
      {
        name: "idx_cashflow",
        background: true,
        partialFilterExpression: {
          "financialConcept.affectsCashFlow": true,
          status: { $in: REALIZED_STATUSES },
        },
      }
    )

    await collection.createIndex(
      {
        churchId: 1,
        status: 1,
        date: 1,
        type: 1,
        "financialConcept.statementCategory": 1,
        "availabilityAccount.symbol": 1,
      },
      {
        name: INCOME_STATEMENT_INDEX,
        background: true,
        partialFilterExpression: {
          status: { $in: REALIZED_STATUSES },
          $or: [
            { "financialConcept.affectsResult": true },
            { "financialConcept.affectsBalance": true },
          ],
        },
      }
    )

    await collection.createIndex(
      {
        churchId: 1,
        date: 1,
        status: 1,
        "costCenter.costCenterId": 1,
      },
      {
        name: "idx_cost_centers",
        background: true,
        partialFilterExpression: {
          status: { $in: REALIZED_STATUSES },
          $or: [
            { "financialConcept.affectsResult": true },
            { "financialConcept.affectsBalance": true },
          ],
        },
      }
    )
  }
}
