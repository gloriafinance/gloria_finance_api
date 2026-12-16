import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { MongoClientFactory } from "@abejarano/ts-mongodb-criteria"
import { AccountType, AvailabilityAccount } from "@/FinanceConfig/domain"
import { AvailabilityAccountMasterMongoRepository } from "@/Financial/infrastructure/persistence/AvailabilityAccountMasterMongoRepository"
import { CostCenterMasterMongoRepository } from "@/Financial/infrastructure/persistence/CostCenterMasterMongoRepository"
import {
  ConceptType,
  CostCenter,
  FinancialRecordStatus,
} from "@/Financial/domain"
import { AvailabilityAccountMongoRepository } from "@/FinanceConfig/infrastructure/presistence/AvailabilityAccountMongoRepository"
import { TypeOperationMoney } from "@/Financial/domain"
import type { Db } from "mongodb"

const mongoTestUri = process.env.MONGO_TEST_URI
const mongoDescribe = mongoTestUri ? describe : describe.skip

mongoDescribe("master movement MongoDB atomicity", () => {
  const marker = `purchase-idempotency-${Date.now()}-${crypto.randomUUID()}`
  const period = { year: 2099, month: 12 }
  let db: Db
  let previousMongoUri: string | undefined

  beforeAll(async () => {
    previousMongoUri = process.env.MONGO_URI
    process.env.MONGO_URI = mongoTestUri
    await MongoClientFactory.closeClient()
    const client = await MongoClientFactory.createClient()
    db = client.db()
  })

  afterAll(async () => {
    await db
      ?.collection("availability_accounts_master")
      .deleteMany({ "availabilityAccount.availabilityAccountId": marker })
    await db?.collection("availability_accounts").deleteMany({
      churchId: marker,
    })
    await db?.collection("financial_records").deleteMany({ churchId: marker })
    await db
      ?.collection("cost_centers_master")
      .deleteMany({ "costCenter.costCenterId": marker })
    await MongoClientFactory.closeClient()
    if (previousMongoUri === undefined) {
      delete process.env.MONGO_URI
    } else {
      process.env.MONGO_URI = previousMongoUri
    }
  })

  it("applies one availability master movement under concurrency", async () => {
    const account = AvailabilityAccount.fromPrimitives({
      availabilityAccountId: marker,
      churchId: marker,
      accountName: "Integration account",
      accountType: AccountType.BANK,
      symbol: "R$",
      balance: 0,
      active: true,
    })
    const repository = new (AvailabilityAccountMasterMongoRepository as any)()

    await Promise.all([
      repository.applyMovement({
        account,
        amount: 500,
        operationType: "MONEY_OUT",
        period,
        financialRecordId: `${marker}-financial`,
      }),
      repository.applyMovement({
        account,
        amount: 500,
        operationType: "MONEY_OUT",
        period,
        financialRecordId: `${marker}-financial`,
      }),
    ])

    const documents = await db
      .collection("availability_accounts_master")
      .find({ "availabilityAccount.availabilityAccountId": marker })
      .toArray()

    expect(documents).toHaveLength(1)
    expect(documents[0]?.totalInput).toBe(0)
    expect(documents[0]?.totalOutput).toBe(500)
    expect(documents[0]?.appliedFinancialRecordIds).toEqual([
      `${marker}-financial`,
    ])
  })

  it("updates an availability balance atomically under concurrency", async () => {
    await db.collection("availability_accounts").insertOne({
      availabilityAccountId: `${marker}-account`,
      churchId: marker,
      accountName: "Atomic account",
      accountType: AccountType.BANK,
      balance: 1000,
      active: true,
      symbol: "R$",
      source: { bankId: `${marker}-bank` },
    })
    const repository = AvailabilityAccountMongoRepository.getInstance()

    await Promise.all([
      repository.applyMovement({
        availabilityAccountId: `${marker}-account`,
        churchId: marker,
        financialRecordId: `${marker}-balance-financial`,
        amount: 500,
        operationType: TypeOperationMoney.MONEY_OUT,
      }),
      repository.applyMovement({
        availabilityAccountId: `${marker}-account`,
        churchId: marker,
        financialRecordId: `${marker}-balance-financial`,
        amount: 500,
        operationType: TypeOperationMoney.MONEY_OUT,
      }),
    ])

    const document = await db.collection("availability_accounts").findOne({
      availabilityAccountId: `${marker}-account`,
    })

    expect(document?.balance).toBe(500)
    expect(document?.appliedFinancialRecordIds).toEqual([
      `${marker}-balance-financial`,
    ])
  })

  it("keeps traditional availability balance writes atomic", async () => {
    const availabilityAccountId = `${marker}-traditional-account`
    await db.collection("availability_accounts").insertOne({
      availabilityAccountId,
      churchId: marker,
      accountName: "Traditional account",
      accountType: AccountType.BANK,
      balance: 1000,
      active: true,
      symbol: "R$",
    })
    const repository = AvailabilityAccountMongoRepository.getInstance()

    await Promise.all([
      repository.applyMovement({
        availabilityAccountId,
        churchId: marker,
        amount: 100,
        operationType: TypeOperationMoney.MONEY_OUT,
      }),
      repository.applyMovement({
        availabilityAccountId,
        churchId: marker,
        amount: 200,
        operationType: TypeOperationMoney.MONEY_OUT,
      }),
    ])

    const document = await db.collection("availability_accounts").findOne({
      availabilityAccountId,
    })

    expect(document?.balance).toBe(700)
    expect(document?.appliedFinancialRecordIds).toBeUndefined()
  })

  it("initializes the inactive availability accumulator to zero", async () => {
    const account = AvailabilityAccount.fromPrimitives({
      availabilityAccountId: `${marker}-income`,
      churchId: marker,
      accountName: "Income account",
      accountType: AccountType.BANK,
      symbol: "R$",
      balance: 0,
      active: true,
    })
    const repository = new (AvailabilityAccountMasterMongoRepository as any)()

    await repository.applyMovement({
      account,
      amount: 500,
      operationType: "MONEY_IN",
      period,
      financialRecordId: `${marker}-income-financial`,
    })

    const document = await db
      .collection("availability_accounts_master")
      .findOne({
        "availabilityAccount.availabilityAccountId": `${marker}-income`,
      })

    expect(document?.totalInput).toBe(500)
    expect(document?.totalOutput).toBe(0)
  })

  it("applies one cost-center master movement under concurrency", async () => {
    const costCenter = CostCenter.fromPrimitives({
      costCenterId: marker,
      churchId: marker,
      name: "Integration center",
    })
    const repository = new (CostCenterMasterMongoRepository as any)()

    await Promise.all([
      repository.applyMovement({
        costCenter,
        availabilityAccount: {
          availabilityAccountId: `${marker}-account`,
          accountName: "Integration account",
          accountType: AccountType.BANK,
          symbol: "R$",
        },
        churchId: marker,
        costCenterId: marker,
        amount: 500,
        period,
        financialRecordId: `${marker}-financial`,
      }),
      repository.applyMovement({
        costCenter,
        availabilityAccount: {
          availabilityAccountId: `${marker}-account`,
          accountName: "Integration account",
          accountType: AccountType.BANK,
          symbol: "R$",
        },
        churchId: marker,
        costCenterId: marker,
        amount: 500,
        period,
        financialRecordId: `${marker}-financial`,
      }),
    ])

    const documents = await db
      .collection("cost_centers_master")
      .find({ "costCenter.costCenterId": marker })
      .toArray()

    expect(documents).toHaveLength(1)
    expect(documents[0]?.total).toBe(500)
    expect(documents[0]?.appliedFinancialRecordIds).toEqual([
      `${marker}-financial`,
    ])
  })

  it("keeps traditional master movements atomic", async () => {
    const account = AvailabilityAccount.fromPrimitives({
      availabilityAccountId: `${marker}-traditional-master-account`,
      churchId: marker,
      accountName: "Traditional master account",
      accountType: AccountType.BANK,
      symbol: "R$",
      balance: 0,
      active: true,
    })
    const costCenter = CostCenter.fromPrimitives({
      costCenterId: `${marker}-traditional-center`,
      churchId: marker,
      name: "Traditional center",
    })
    const availabilityRepository = new (
      AvailabilityAccountMasterMongoRepository as any
    )()
    const costCenterRepository = new (CostCenterMasterMongoRepository as any)()

    await Promise.all([
      availabilityRepository.applyMovement({
        account,
        amount: 100,
        operationType: "MONEY_OUT",
        period,
      }),
      availabilityRepository.applyMovement({
        account,
        amount: 200,
        operationType: "MONEY_OUT",
        period,
      }),
      costCenterRepository.applyMovement({
        costCenter,
        availabilityAccount: {
          availabilityAccountId: account.getAvailabilityAccountId(),
          accountName: account.getAccountName(),
          accountType: account.getType(),
          symbol: account.getSymbol(),
        },
        churchId: marker,
        costCenterId: costCenter.getCostCenterId(),
        amount: 100,
        period,
      }),
      costCenterRepository.applyMovement({
        costCenter,
        availabilityAccount: {
          availabilityAccountId: account.getAvailabilityAccountId(),
          accountName: account.getAccountName(),
          accountType: account.getType(),
          symbol: account.getSymbol(),
        },
        churchId: marker,
        costCenterId: costCenter.getCostCenterId(),
        amount: 200,
        period,
      }),
    ])

    const availabilityMaster = await db
      .collection("availability_accounts_master")
      .findOne({
        "availabilityAccount.availabilityAccountId":
          account.getAvailabilityAccountId(),
      })
    const costCenterMaster = await db
      .collection("cost_centers_master")
      .findOne({
        "costCenter.costCenterId": costCenter.getCostCenterId(),
      })

    expect(availabilityMaster?.totalOutput).toBe(300)
    expect(costCenterMaster?.total).toBe(300)
  })

  it("keeps cost-center totals isolated by currency", async () => {
    const costCenter = CostCenter.fromPrimitives({
      costCenterId: `${marker}-currency`,
      churchId: marker,
      name: "Multi-currency center",
    })
    const repository = new (CostCenterMasterMongoRepository as any)()

    await repository.applyMovement({
      costCenter,
      availabilityAccount: {
        availabilityAccountId: `${marker}-brl-account`,
        accountName: "BRL account",
        accountType: AccountType.BANK,
        symbol: "R$",
      },
      churchId: marker,
      costCenterId: `${marker}-currency`,
      amount: 500,
      period,
      financialRecordId: `${marker}-brl-financial`,
    })
    await repository.applyMovement({
      costCenter,
      availabilityAccount: {
        availabilityAccountId: `${marker}-usd-account`,
        accountName: "USD account",
        accountType: AccountType.BANK,
        symbol: "$",
      },
      churchId: marker,
      costCenterId: `${marker}-currency`,
      amount: 100,
      period,
      financialRecordId: `${marker}-usd-financial`,
    })

    const documents = await db
      .collection("cost_centers_master")
      .find({ "costCenter.costCenterId": `${marker}-currency` })
      .toArray()

    expect(documents).toHaveLength(2)
    expect(
      documents.map((document) => ({
        symbol: document.symbol,
        total: document.total,
      }))
    ).toEqual(
      expect.arrayContaining([
        { symbol: "R$", total: 500 },
        { symbol: "$", total: 100 },
      ])
    )
  })

  it("preserves availability markers during a rebuild", async () => {
    const availabilityAccountId = `${marker}-rebuild-account`
    const financialRecordId = `${marker}-rebuild-availability-financial`
    const date = new Date(Date.UTC(period.year, period.month - 1, 15))

    await db.collection("financial_records").insertOne({
      financialRecordId,
      churchId: marker,
      amount: 500,
      date,
      type: ConceptType.PURCHASE,
      status: FinancialRecordStatus.CLEARED,
      availabilityAccount: {
        availabilityAccountId,
        accountName: "Rebuild account",
        accountType: AccountType.BANK,
        symbol: "R$",
      },
      financialConcept: {
        affectsCashFlow: true,
      },
    })

    const repository = new (AvailabilityAccountMasterMongoRepository as any)()
    await repository.rebuildAvailabilityAccountsMaster({
      churchId: marker,
      year: period.year,
      month: period.month,
    })

    const account = AvailabilityAccount.fromPrimitives({
      availabilityAccountId,
      churchId: marker,
      accountName: "Rebuild account",
      accountType: AccountType.BANK,
      symbol: "R$",
      balance: 0,
      active: true,
    })
    await repository.applyMovement({
      account,
      amount: 500,
      operationType: "MONEY_OUT",
      period,
      financialRecordId,
    })

    const document = await db
      .collection("availability_accounts_master")
      .findOne({
        "availabilityAccount.availabilityAccountId": availabilityAccountId,
      })

    expect(document?.totalOutput).toBe(500)
    expect(document?.appliedFinancialRecordIds).toEqual([financialRecordId])
  })

  it("preserves cost-center markers and currency separation during a rebuild", async () => {
    const costCenterId = `${marker}-rebuild-center`
    const brlFinancialRecordId = `${marker}-rebuild-brl-financial`
    const usdFinancialRecordId = `${marker}-rebuild-usd-financial`
    const date = new Date(Date.UTC(period.year, period.month - 1, 16))

    await db.collection("financial_records").insertMany([
      {
        financialRecordId: brlFinancialRecordId,
        churchId: marker,
        amount: 500,
        date,
        type: ConceptType.PURCHASE,
        status: FinancialRecordStatus.CLEARED,
        costCenter: { costCenterId, name: "Rebuild center" },
        availabilityAccount: { symbol: "R$" },
        financialConcept: { affectsResult: true },
      },
      {
        financialRecordId: usdFinancialRecordId,
        churchId: marker,
        amount: 100,
        date,
        type: ConceptType.PURCHASE,
        status: FinancialRecordStatus.CLEARED,
        costCenter: { costCenterId, name: "Rebuild center" },
        availabilityAccount: { symbol: "$" },
        financialConcept: { affectsResult: true },
      },
    ])

    const repository = new (CostCenterMasterMongoRepository as any)()
    await repository.rebuildCostCentersMaster({
      churchId: marker,
      year: period.year,
      month: period.month,
    })

    const costCenter = CostCenter.fromPrimitives({
      costCenterId,
      churchId: marker,
      name: "Rebuild center",
    })
    for (const [symbol, amount, financialRecordId] of [
      ["R$", 500, brlFinancialRecordId],
      ["$", 100, usdFinancialRecordId],
    ] as const) {
      await repository.applyMovement({
        costCenter,
        availabilityAccount: {
          availabilityAccountId: `${marker}-${symbol}-account`,
          accountName: `${symbol} account`,
          accountType: AccountType.BANK,
          symbol,
        },
        churchId: marker,
        costCenterId,
        amount,
        period,
        financialRecordId,
      })
    }

    const documents = await db
      .collection("cost_centers_master")
      .find({ "costCenter.costCenterId": costCenterId })
      .toArray()

    expect(documents).toHaveLength(2)
    expect(
      documents.map((document) => ({
        symbol: document.symbol,
        total: document.total,
        ids: document.appliedFinancialRecordIds,
      }))
    ).toEqual(
      expect.arrayContaining([
        {
          symbol: "R$",
          total: 500,
          ids: [brlFinancialRecordId],
        },
        {
          symbol: "$",
          total: 100,
          ids: [usdFinancialRecordId],
        },
      ])
    )
  })
})
