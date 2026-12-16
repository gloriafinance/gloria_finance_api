module.exports = {
  /**
   * Adds the durable uniqueness constraints used by purchase financial
   * operations. Existing documents are not rewritten or deleted; duplicate
   * keys fail the migration explicitly so they can be reviewed first.
   */
  async up(db) {
    await assertUniqueBeforeIndex(
      db.collection("purchases"),
      ["churchId", "operationId"],
      { operationId: { $type: "string" } }
    )
    await createIfMissing(
      db.collection("purchases"),
      "idx_purchases_operation_unique",
      {
        churchId: 1,
        operationId: 1,
      },
      {
        unique: true,
        partialFilterExpression: { operationId: { $type: "string" } },
      }
    )

    await assertUniqueBeforeIndex(
      db.collection("financial_records"),
      ["churchId", "operationId"],
      { operationId: { $type: "string" } }
    )
    await createIfMissing(
      db.collection("financial_records"),
      "idx_financial_records_operation_unique",
      { churchId: 1, operationId: 1 },
      {
        unique: true,
        partialFilterExpression: { operationId: { $type: "string" } },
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

    await assertUniqueBeforeIndex(
      db.collection("movement_bank"),
      "financialRecordId",
      { financialRecordId: { $type: "string" } }
    )
    await createIfMissing(
      db.collection("movement_bank"),
      "idx_movement_bank_financial_record_unique",
      { financialRecordId: 1 },
      {
        unique: true,
        partialFilterExpression: { financialRecordId: { $type: "string" } },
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

async function assertUniqueBeforeIndex(collection, fields, match = {}) {
  const normalizedFields = Array.isArray(fields) ? fields : [fields]
  const groupId =
    normalizedFields.length === 1
      ? `$${normalizedFields[0]}`
      : Object.fromEntries(
          normalizedFields.map((field) => [field, `$${field}`])
        )
  const duplicate = await collection
    .aggregate([
      { $match: match },
      { $group: { _id: groupId, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $limit: 1 },
    ])
    .next()

  if (duplicate) {
    throw new Error(
      `Cannot create unique ${normalizedFields.join(", ")} index: duplicate value ${JSON.stringify(duplicate._id)}`
    )
  }
}
