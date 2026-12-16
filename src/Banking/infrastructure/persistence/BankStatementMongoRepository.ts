import { Logger } from "@/Shared/adapter/CustomLogger"
import {
  BankStatement,
  BankStatementStatus,
  type IBankStatementRepository,
} from "@/Banking/domain"
import {
  MongoRepository,
  MongoTransaction,
} from "@abejarano/ts-mongodb-criteria"
import { Collection } from "mongodb"

export class BankStatementMongoRepository
  extends MongoRepository<BankStatement>
  implements IBankStatementRepository
{
  private static instance: BankStatementMongoRepository
  private readonly logger = Logger(BankStatementMongoRepository.name)
  private constructor() {
    super(BankStatement)
  }

  static getInstance(): BankStatementMongoRepository {
    if (!BankStatementMongoRepository.instance) {
      BankStatementMongoRepository.instance = new BankStatementMongoRepository()
    }

    return BankStatementMongoRepository.instance
  }

  async bulkInsert(statements: BankStatement[]): Promise<void> {
    if (statements.length === 0) {
      return
    }

    const collection = await this.collection()
    const documents = statements.map((statement) => statement.toPrimitives())

    try {
      await collection.insertMany(documents as any[], { ordered: false })
    } catch (error: unknown) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        (error as { code: number }).code === 11000
      ) {
        this.logger.info("Duplicate bank statements ignored during bulk insert")
        return
      }

      throw error
    }
  }

  async updateStatus(
    statementId: string,
    status: BankStatementStatus,
    financialRecordId?: string,
    transaction?: MongoTransaction
  ): Promise<void> {
    const collection = await this.collection()
    const session = MongoTransaction.sessionFor(transaction)
    const now = new Date()
    const update: Record<string, unknown> = {
      reconciliationStatus: status,
      updatedAt: now,
    }

    const operations: Record<string, any> = {
      $set: update,
    }

    if (financialRecordId) {
      operations.$set.financialRecordId = financialRecordId
      operations.$set.reconciledAt = now
    } else if (status !== BankStatementStatus.RECONCILED) {
      operations.$unset = {
        financialRecordId: "",
        reconciledAt: "",
      }
    }

    await collection.updateOne(
      { bankStatementId: statementId },
      operations,
      session ? { session } : undefined
    )
  }

  protected ensureIndexes(collection: Collection): Promise<void> {
    return Promise.resolve(undefined)
  }
}
