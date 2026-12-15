module.exports = {
  /**
   * Adds the durable uniqueness constraints used by purchase financial
   * operations. Existing documents are not rewritten or deleted; duplicate
   * master keys fail the migration explicitly so they can be reviewed first.
   */
  async up(db) {
    await createIfMissing(
      db.collection("purchases"),
      "idx_purchases_operation_unique",
      {
        churchId: 1,
        operationId: 1,
      },
      {
        unique: true,
        partialFilterExpression: { operationId: { $exists: true } },
      }
    )

    await createIfMissing(
      db.collection("financial_records"),
      "idx_financial_records_operation_unique",
      { churchId: 1, operationId: 1 },
      {
        unique: true,
        partialFilterExpression: { operationId: { $exists: true } },
      }
    )

    await assertUniqueBeforeIndex(
      db.collection("availability_accounts_master"),
      "availabilityAccountMasterId"
    )
    await createIfMissing(
      db.collection("availability_accounts_master"),
      "idx_availability_account_master_unique",
      { availabilityAccountMasterId: 1 },
      { unique: true }
    )

    await assertUniqueBeforeIndex(
      db.collection("cost_centers_master"),
      "costCenterMasterId"
    )
    await createIfMissing(
      db.collection("cost_centers_master"),
      "idx_cost_center_master_unique",
      { costCenterMasterId: 1 },
      { unique: true }
    )

    await createIfMissing(
      db.collection("movement_bank"),
      "idx_movement_bank_financial_record_unique",
      { financialRecordId: 1 },
      {
        unique: true,
        partialFilterExpression: { financialRecordId: { $exists: true } },
      }
    )
  },

  async down(db) {
    for (const [collectionName, indexName] of [
      ["purchases", "idx_purchases_operation_unique"],
      ["financial_records", "idx_financial_records_operation_unique"],
      [
        "availability_accounts_master",
        "idx_availability_account_master_unique",
      ],
      ["cost_centers_master", "idx_cost_center_master_unique"],
      ["movement_bank", "idx_movement_bank_financial_record_unique"],
    ]) {
      const collection = db.collection(collectionName)
      if (await collection.indexExists(indexName)) {
        await collection.dropIndex(indexName)
      }
    }
  },
}

async function createIfMissing(collection, name, key, options) {
  if (!(await collection.indexExists(name))) {
    await collection.createIndex(key, { ...options, name })
  }
}

async function assertUniqueBeforeIndex(collection, field) {
  const duplicate = await collection
    .aggregate([
      { $match: { [field]: { $exists: true } } },
      { $group: { _id: `$${field}`, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $limit: 1 },
    ])
    .next()

  if (duplicate) {
    throw new Error(
      `Cannot create unique ${field} index: duplicate value ${duplicate._id}`
    )
  }
}
