import { MongoRepository } from "@abejarano/ts-mongodb-criteria"
import { FinanceRecord } from "@/Financial/domain"
import { requireFinancialCurrencySymbol } from "@/Financial/domain/FinancialCurrencySymbol"
import { GenericException } from "@/Shared/domain"
import type { Collection, Document, Filter } from "mongodb"
import type {
  CashFlowBucketDetail,
  CashFlowBucketDetailsFilters,
  CashFlowFilters,
  CashFlowGroupBy,
  CashFlowProjectionResult,
  CashFlowReportResult,
  CashFlowSeriesRow,
  ICashFlowRepository,
} from "@/Reports/domain"

const ENTRY_TYPES = ["INCOME", "INIT_BALANCE"]
const EXIT_TYPES = ["OUTGO", "PURCHASE"]
const REALIZED_STATUSES = ["CLEARED", "RECONCILED"]
const FLOW_TYPES = [...ENTRY_TYPES, ...EXIT_TYPES]

// Match the ECMAScript whitespace set used by requireFinancialCurrencySymbol.
const SYMBOL_TRIM_CHARS =
  "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
const validSymbol = {
  $cond: [
    { $eq: [{ $type: "$availabilityAccount.symbol" }, "string"] },
    {
      $and: [
        { $ne: ["$availabilityAccount.symbol", ""] },
        {
          $eq: [
            "$availabilityAccount.symbol",
            {
              $trim: {
                input: "$availabilityAccount.symbol",
                chars: SYMBOL_TRIM_CHARS,
              },
            },
          ],
        },
      ],
    },
    false,
  ],
}

// Historical compatibility with published currency-filtered cash flow:
// only missing snapshot symbols before 2026 are excluded, never inferred.
const legacyMissingSymbol = {
  $and: [
    { $lt: ["$date", new Date("2026-01-01T00:00:00.000Z")] },
    { $eq: [{ $type: "$availabilityAccount" }, "object"] },
    { $eq: [{ $type: "$availabilityAccount.symbol" }, "missing"] },
  ],
}
const excludedLegacyMissingSymbols = {
  $sum: { $cond: [legacyMissingSymbol, 1, 0] },
}
const omitLegacyMissingSymbols = {
  $match: { $expr: { $not: [legacyMissingSymbol] } },
}

// Domain amounts are JS numbers; safe legacy longs round-trip without loss.
const validAmount = {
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
        case: { $in: [{ $type: "$amount" }, ["int", "double"]] },
        then: { $not: [{ $in: ["$amount", [NaN, Infinity, -Infinity]] }] },
      },
    ],
    default: false,
  },
}

const invalidAmounts = { $sum: { $cond: [{ $eq: ["$amount", null] }, 1, 0] } }

const assertAmounts = (invalid: number, ...amounts: number[]): void => {
  if (invalid !== 0 || amounts.some((amount) => !Number.isFinite(amount))) {
    throw new GenericException(
      "Invalid financial amount or currency in cash flow"
    )
  }
}

const INVALID_FINANCE_RECORD_DATE = new Date("1970-01-01T00:00:00.000Z")

const DEFAULT_PROJECTION_BUCKETS: Record<CashFlowGroupBy, number> = {
  day: 7,
  week: 4,
  month: 3,
}

type CashFlowNormalizedFilters = Omit<
  CashFlowFilters,
  "availabilityAccountId" | "includeProjection" | "projectionBuckets"
> & {
  availabilityAccountIds?: string[]
  includeProjection: boolean
  projectionBuckets: number
}

type CashFlowBucketAggregate = {
  invalidAmounts: number
  period: Date
  entries: number
  exits: number
  net: number
}

const getDateTruncUnit = (
  groupBy: CashFlowGroupBy
): "day" | "week" | "month" => {
  if (groupBy === "day") return "day"
  if (groupBy === "week") return "week"
  return "month"
}

const roundAmount = (value: number): number => {
  assertAmounts(0, value)
  const rounded = Math.round(value * 100) / 100
  assertAmounts(0, rounded)
  return Object.is(rounded, -0) ? 0 : rounded
}

const normalizeStringArray = (
  value?: string | string[]
): string[] | undefined => {
  if (value === undefined || value === null) {
    return undefined
  }

  const items = (Array.isArray(value) ? value : [value])
    .flatMap((entry) => String(entry).split(","))
    .map((entry) => entry.trim())
    .filter(Boolean)

  return items.length > 0 ? Array.from(new Set(items)) : undefined
}

const truncateDateToBucket = (date: Date, groupBy: CashFlowGroupBy): Date => {
  const year = date.getUTCFullYear()
  const month = date.getUTCMonth()
  const day = date.getUTCDate()

  if (groupBy === "month") {
    return new Date(Date.UTC(year, month, 1, 0, 0, 0, 0))
  }

  if (groupBy === "week") {
    const start = new Date(Date.UTC(year, month, day, 0, 0, 0, 0))
    start.setUTCDate(start.getUTCDate() - start.getUTCDay())
    return start
  }

  return new Date(Date.UTC(year, month, day, 0, 0, 0, 0))
}

const addBuckets = (
  date: Date,
  groupBy: CashFlowGroupBy,
  count: number
): Date => {
  const next = new Date(date.getTime())

  if (groupBy === "month") {
    return new Date(
      Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + count, 1, 0, 0, 0, 0)
    )
  }

  if (groupBy === "week") {
    next.setUTCDate(next.getUTCDate() + count * 7)
    return next
  }

  next.setUTCDate(next.getUTCDate() + count)
  return next
}

const subtractMonthsUtc = (date: Date, months: number): Date =>
  new Date(
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth() - months,
      date.getUTCDate(),
      0,
      0,
      0,
      0
    )
  )

export class CashFlowMongoRepository
  extends MongoRepository<FinanceRecord>
  implements ICashFlowRepository
{
  private static instance: CashFlowMongoRepository

  constructor() {
    super(FinanceRecord)
  }

  static getInstance(): CashFlowMongoRepository {
    if (CashFlowMongoRepository.instance) {
      return CashFlowMongoRepository.instance
    }
    CashFlowMongoRepository.instance = new CashFlowMongoRepository()
    return CashFlowMongoRepository.instance
  }

  async getCashFlowDirectReport(
    rawFilters: CashFlowFilters
  ): Promise<CashFlowReportResult> {
    const filters = this.normalizeFilters(rawFilters)
    const collection = await this.collection()

    const [openingRow] = await collection
      .aggregate<{
        openingBalance: number
        invalidAmounts: number
        excludedLegacyMissingSymbols: number
      }>(this.buildOpeningBalancePipeline(filters))
      .toArray()

    if (openingRow) {
      assertAmounts(openingRow.invalidAmounts, openingRow.openingBalance)
    }
    const openingBalance = openingRow?.openingBalance ?? 0

    const [summaryRow] = await collection
      .aggregate<{
        entries: number
        exits: number
        net: number
        invalidAmounts: number
        excludedLegacyMissingSymbols: number
      }>(this.buildCashFlowSummaryPipeline(filters))
      .toArray()

    if (summaryRow) {
      assertAmounts(
        summaryRow.invalidAmounts,
        summaryRow.entries,
        summaryRow.exits,
        summaryRow.net
      )
    }

    const seriesRows = await collection
      .aggregate<CashFlowSeriesRow & { invalidAmounts: number }>(
        this.buildCashFlowSeriesPipeline(filters, openingBalance)
      )
      .toArray()
    const series = seriesRows.map(({ invalidAmounts, ...row }) => {
      assertAmounts(
        invalidAmounts,
        row.entries,
        row.exits,
        row.net,
        row.runningBalance
      )
      return row
    })
    const lastSeriesRow = series.at(-1)

    const summary = {
      openingBalance,
      entries: summaryRow?.entries ?? 0,
      exits: summaryRow?.exits ?? 0,
      net: summaryRow?.net ?? 0,
      closingBalance: lastSeriesRow
        ? lastSeriesRow.runningBalance
        : roundAmount(openingBalance + (summaryRow?.net ?? 0)),
    }

    const projection = await this.buildProjection(
      collection,
      filters,
      summary.closingBalance,
      series
    )

    return {
      summary,
      series,
      projection,
      coverage: {
        excludedLegacyMissingSymbolBeforeStart:
          openingRow?.excludedLegacyMissingSymbols ?? 0,
        excludedLegacyMissingSymbolInRange:
          summaryRow?.excludedLegacyMissingSymbols ?? 0,
      },
    }
  }

  async getCashFlowBucketDetails(
    rawFilters: CashFlowBucketDetailsFilters
  ): Promise<CashFlowBucketDetail[]> {
    const filters = this.normalizeFilters(rawFilters)
    const collection = await this.collection()

    const rows = await collection
      .aggregate<CashFlowBucketDetail>(
        this.buildCashFlowBucketDetailsPipeline(
          filters,
          filters.startDate,
          filters.endDate
        )
      )
      .toArray()
    for (const row of rows) assertAmounts(0, row.amount)
    return rows
  }

  protected override async ensureIndexes(
    collection: Collection
  ): Promise<void> {
    await collection.createIndex({
      churchId: 1,
      status: 1,
      date: 1,
    })

    await collection.createIndex({
      churchId: 1,
      "availabilityAccount.availabilityAccountId": 1,
      status: 1,
      date: 1,
    })

    await collection.createIndex({
      churchId: 1,
      "costCenter.costCenterId": 1,
      status: 1,
      date: 1,
    })
  }

  private normalizeFilters(
    rawFilters: CashFlowFilters
  ): CashFlowNormalizedFilters {
    if (
      typeof rawFilters.churchId !== "string" ||
      !rawFilters.churchId ||
      rawFilters.churchId.trim() !== rawFilters.churchId
    ) {
      throw new GenericException("Cash flow requires an exact churchId")
    }
    requireFinancialCurrencySymbol(rawFilters.symbol)
    if (
      !(rawFilters.startDate instanceof Date) ||
      !(rawFilters.endDate instanceof Date) ||
      !Number.isFinite(rawFilters.startDate.getTime()) ||
      !Number.isFinite(rawFilters.endDate.getTime()) ||
      rawFilters.startDate.getTime() > rawFilters.endDate.getTime() ||
      !["day", "week", "month"].includes(rawFilters.groupBy)
    ) {
      throw new GenericException("Invalid cash flow date range or group")
    }
    return {
      ...rawFilters,
      availabilityAccountIds: normalizeStringArray(
        rawFilters.availabilityAccountId
      ),
      includeProjection: rawFilters.includeProjection === true,
      projectionBuckets:
        rawFilters.projectionBuckets && rawFilters.projectionBuckets > 0
          ? rawFilters.projectionBuckets
          : DEFAULT_PROJECTION_BUCKETS[rawFilters.groupBy],
    }
  }

  private async buildProjection(
    collection: Collection,
    filters: CashFlowNormalizedFilters,
    closingBalance: number,
    series: CashFlowSeriesRow[]
  ): Promise<CashFlowProjectionResult> {
    if (!filters.includeProjection) {
      return {
        status: "unavailable",
        historicalMonthCount: 0,
        buckets: [],
      }
    }

    const historicalStartDate = subtractMonthsUtc(filters.endDate, 3)
    const historicalBuckets = await collection
      .aggregate<CashFlowBucketAggregate>(
        this.buildBucketAggregatePipeline(
          filters,
          historicalStartDate,
          filters.endDate
        )
      )
      .toArray()

    if (historicalBuckets.length === 0) {
      return {
        status: "unavailable",
        historicalMonthCount: 0,
        buckets: [],
      }
    }

    for (const row of historicalBuckets) {
      assertAmounts(row.invalidAmounts, row.entries, row.exits, row.net)
    }
    const entriesAverage = roundAmount(
      historicalBuckets.reduce((sum, row) => sum + row.entries, 0) /
        historicalBuckets.length
    )
    const exitsAverage = roundAmount(
      historicalBuckets.reduce((sum, row) => sum + row.exits, 0) /
        historicalBuckets.length
    )
    const netAverage = roundAmount(entriesAverage - exitsAverage)

    const uniqueMonths = new Set(
      historicalBuckets.map(
        (row) =>
          `${row.period.getUTCFullYear()}-${row.period.getUTCMonth() + 1}`
      )
    ).size

    const status = uniqueMonths >= 3 ? "available" : "degraded"

    const lastRealizedRow = series.at(-1)
    const anchorDate =
      lastRealizedRow?.period ??
      truncateDateToBucket(filters.endDate, filters.groupBy)

    const buckets = []
    let previousBalance = closingBalance

    for (let index = 1; index <= filters.projectionBuckets; index++) {
      const period = addBuckets(anchorDate, filters.groupBy, index)
      const projectedBalance = roundAmount(previousBalance + netAverage)

      buckets.push({
        period,
        projectedEntries: entriesAverage,
        projectedExits: exitsAverage,
        projectedNet: netAverage,
        projectedBalance,
      })

      previousBalance = projectedBalance
    }

    return {
      status,
      historicalMonthCount: uniqueMonths,
      buckets,
    }
  }

  private buildCashFlowSummaryPipeline(
    filters: CashFlowNormalizedFilters
  ): Document[] {
    return [
      {
        $match: this.buildMatchWithDateRange(
          filters,
          filters.startDate,
          filters.endDate
        ),
      },
      this.checkedAmount(filters),
      {
        $group: {
          _id: null,
          invalidAmounts,
          excludedLegacyMissingSymbols,
          entries: {
            $sum: {
              $cond: [{ $in: ["$type", ENTRY_TYPES] }, "$amount", 0],
            },
          },
          exits: {
            $sum: {
              $cond: [{ $in: ["$type", EXIT_TYPES] }, "$amount", 0],
            },
          },
        },
      },
      {
        $project: {
          _id: 0,
          invalidAmounts: 1,
          excludedLegacyMissingSymbols: 1,
          entries: { $round: ["$entries", 2] },
          exits: { $round: ["$exits", 2] },
          net: {
            $round: [{ $subtract: ["$entries", "$exits"] }, 2],
          },
        },
      },
    ]
  }

  private buildCashFlowBucketDetailsPipeline(
    filters: CashFlowNormalizedFilters,
    bucketStartDate: Date,
    bucketEndDate: Date
  ): Document[] {
    return [
      {
        $match: this.buildMatchWithDateRange(
          filters,
          bucketStartDate,
          bucketEndDate
        ),
      },
      omitLegacyMissingSymbols,
      this.checkedAmount(filters),
      {
        $project: {
          _id: 0,
          financialRecordId: 1,
          date: 1,
          description: 1,
          amount: { $round: ["$amount", 2] },
          type: 1,
          flowType: {
            $cond: [{ $in: ["$type", EXIT_TYPES] }, "exit", "entry"],
          },
          status: 1,
          accountId: "$availabilityAccount.availabilityAccountId",
          accountName: "$availabilityAccount.accountName",
          accountType: "$availabilityAccount.accountType",
          categoryId: "$financialConcept.financialConceptId",
          categoryName: "$financialConcept.name",
          categoryType: "$financialConcept.type",
          statementCategory: "$financialConcept.statementCategory",
          costCenterId: "$costCenter.costCenterId",
          costCenterName: "$costCenter.name",
          voucher: 1,
        },
      },
      { $sort: { date: 1, financialRecordId: 1 } },
    ]
  }

  private buildOpeningBalancePipeline(filters: CashFlowNormalizedFilters) {
    return [
      {
        $match: this.buildDateMatch({
          ...this.buildBaseMatch(filters),
          date: {
            $lt: filters.startDate,
          },
        }),
      },
      this.checkedAmount(filters),
      {
        $addFields: {
          signedAmount: {
            $switch: {
              branches: [
                {
                  case: { $in: ["$type", ENTRY_TYPES] },
                  then: "$amount",
                },
                {
                  case: { $in: ["$type", EXIT_TYPES] },
                  then: { $multiply: ["$amount", -1] },
                },
              ],
              default: 0,
            },
          },
        },
      },
      {
        $group: {
          _id: null,
          invalidAmounts,
          excludedLegacyMissingSymbols,
          openingBalance: { $sum: "$signedAmount" },
        },
      },
      {
        $project: {
          _id: 0,
          invalidAmounts: 1,
          excludedLegacyMissingSymbols: 1,
          openingBalance: { $round: ["$openingBalance", 2] },
        },
      },
    ]
  }

  private buildCashFlowSeriesPipeline(
    filters: CashFlowNormalizedFilters,
    openingBalance: number
  ): Document[] {
    const unit = getDateTruncUnit(filters.groupBy)

    return [
      {
        $match: this.buildMatchWithDateRange(
          filters,
          filters.startDate,
          filters.endDate
        ),
      },
      omitLegacyMissingSymbols,
      this.checkedAmount(filters),
      {
        $addFields: {
          bucket: {
            $dateTrunc: {
              date: "$date",
              unit,
              timezone: "UTC",
            },
          },
          normalizedType: {
            $switch: {
              branches: [
                {
                  case: { $eq: ["$type", "INCOME"] },
                  then: "INCOME",
                },
                {
                  case: { $in: ["$type", EXIT_TYPES] },
                  then: "OUTGO",
                },
                {
                  case: { $eq: ["$type", "INIT_BALANCE"] },
                  then: "INIT_BALANCE",
                },
              ],
              default: "IGNORE",
            },
          },
        },
      },
      {
        $match: {
          normalizedType: { $in: ["INCOME", "OUTGO", "INIT_BALANCE"] },
        },
      },
      {
        $group: {
          _id: "$bucket",
          invalidAmounts,
          entries: {
            $sum: {
              $cond: [
                { $in: ["$normalizedType", ["INCOME", "INIT_BALANCE"]] },
                "$amount",
                0,
              ],
            },
          },
          exits: {
            $sum: {
              $cond: [{ $eq: ["$normalizedType", "OUTGO"] }, "$amount", 0],
            },
          },
        },
      },
      {
        $project: {
          _id: 0,
          period: "$_id",
          invalidAmounts: 1,
          entries: { $round: ["$entries", 2] },
          exits: { $round: ["$exits", 2] },
          net: {
            $round: [{ $subtract: ["$entries", "$exits"] }, 2],
          },
        },
      },
      { $sort: { period: 1 } },
      {
        $setWindowFields: {
          sortBy: { period: 1 },
          output: {
            runningNet: {
              $sum: "$net",
              window: {
                documents: ["unbounded", "current"],
              },
            },
          },
        },
      },
      {
        $addFields: {
          runningBalance: {
            $round: [{ $add: [openingBalance, "$runningNet"] }, 2],
          },
        },
      },
      {
        $project: {
          period: 1,
          invalidAmounts: 1,
          entries: 1,
          exits: 1,
          net: 1,
          runningBalance: 1,
        },
      },
      { $sort: { period: 1 } },
    ]
  }

  private buildBucketAggregatePipeline(
    filters: CashFlowNormalizedFilters,
    startDate: Date,
    endDate: Date
  ): Document[] {
    const unit = getDateTruncUnit(filters.groupBy)

    return [
      {
        $match: this.buildMatchWithDateRange(filters, startDate, endDate),
      },
      omitLegacyMissingSymbols,
      this.checkedAmount(filters),
      {
        $group: {
          _id: {
            $dateTrunc: {
              date: "$date",
              unit,
              timezone: "UTC",
            },
          },
          invalidAmounts,
          entries: {
            $sum: {
              $cond: [{ $in: ["$type", ENTRY_TYPES] }, "$amount", 0],
            },
          },
          exits: {
            $sum: {
              $cond: [{ $in: ["$type", EXIT_TYPES] }, "$amount", 0],
            },
          },
        },
      },
      {
        $project: {
          _id: 0,
          period: "$_id",
          invalidAmounts: 1,
          entries: { $round: ["$entries", 2] },
          exits: { $round: ["$exits", 2] },
          net: {
            $round: [{ $subtract: ["$entries", "$exits"] }, 2],
          },
        },
      },
      { $sort: { period: 1 } },
    ]
  }

  // Keep corrupt eligible rows in each aggregate. Null checked amounts
  // reject the report; excluded legacy rows contribute zero only in the
  // opening/summary aggregates so their omission can be counted.
  private checkedAmount(filters: CashFlowNormalizedFilters): Document {
    return {
      $set: {
        amount: {
          $cond: [
            legacyMissingSymbol,
            0,
            {
              $cond: [
                {
                  $and: [
                    {
                      $eq: [
                        "$availabilityAccount.symbol",
                        { $literal: filters.symbol },
                      ],
                    },
                    validAmount,
                  ],
                },
                "$amount",
                null,
              ],
            },
          ],
        },
      },
    }
  }

  private buildBaseMatch(filters: CashFlowNormalizedFilters): Filter<Document> {
    const match: Filter<Document> = {
      churchId: filters.churchId,
      status: { $in: REALIZED_STATUSES },
      "financialConcept.affectsCashFlow": true,
      type: { $in: FLOW_TYPES },
      $expr: {
        $and: [
          { $eq: ["$churchId", { $literal: filters.churchId }] },
          { $in: ["$status", REALIZED_STATUSES] },
          { $eq: ["$financialConcept.affectsCashFlow", true] },
          { $in: ["$type", FLOW_TYPES] },
          { $eq: [{ $type: "$date" }, "date"] },
          {
            $or: [
              {
                $eq: [
                  "$availabilityAccount.symbol",
                  { $literal: filters.symbol },
                ],
              },
              { $not: [validSymbol] },
            ],
          },
        ],
      },
    }

    if (filters.availabilityAccountIds?.length) {
      match["availabilityAccount.availabilityAccountId"] = {
        $in: filters.availabilityAccountIds,
      }
    }

    if (filters.method) {
      match["availabilityAccount.accountType"] = filters.method
    }

    if (filters.costCenterId) {
      match["costCenter.costCenterId"] = filters.costCenterId
    }

    return match
  }

  private buildMatchWithDateRange(
    filters: CashFlowNormalizedFilters,
    startDate: Date,
    endDate: Date
  ): Filter<Document> {
    return this.buildDateMatch({
      ...this.buildBaseMatch(filters),
      date: {
        $gte: startDate,
        $lte: endDate,
      },
    })
  }

  private buildDateMatch(match: Filter<Document>): Filter<Document> {
    return {
      ...match,
      date: {
        ...((match.date as Record<string, unknown>) ?? {}),
        $ne: INVALID_FINANCE_RECORD_DATE,
      },
    }
  }
}
