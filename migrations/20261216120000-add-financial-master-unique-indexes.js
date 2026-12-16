async function assertNoDuplicates(db, collectionName, field) {
  const duplicates = await db
    .collection(collectionName)
    .aggregate([
      { $match: { [field]: { $exists: true } } },
      { $group: { _id: `$${field}`, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $limit: 1 },
    ])
    .toArray()

  if (duplicates.length > 0) {
    throw new Error(
      `Cannot create unique index on ${collectionName}.${field}: duplicate value ${JSON.stringify(duplicates[0]._id)}`
    )
  }
}

async function ensureUniqueIndex(db, collectionName, field, indexName) {
  const exists = await db
    .listCollections({ name: collectionName }, { nameOnly: true })
    .hasNext()

  if (!exists) {
    return
  }

  await assertNoDuplicates(db, collectionName, field)

  await db.collection(collectionName).createIndex(
    { [field]: 1 },
    {
      unique: true,
      name: indexName,
      partialFilterExpression: { [field]: { $exists: true } },
    }
  )
}

module.exports = {
  /**
   * @param db {import('mongodb').Db}
   * @param client {import('mongodb').MongoClient}
   * @returns {Promise<void>}
   */
  async up(db, client) {
    await ensureUniqueIndex(
      db,
      "availability_accounts_master",
      "availabilityAccountMasterId",
      "idx_availability_account_master_id_unique"
    )
    await ensureUniqueIndex(
      db,
      "cost_centers_master",
      "costCenterMasterId",
      "idx_cost_center_master_id_unique"
    )
  },

  /**
   * @param db {import('mongodb').Db}
   * @param client {import('mongodb').MongoClient}
   * @returns {Promise<void>}
   */
  async down(db, client) {
    for (const [collectionName, indexName] of [
      [
        "availability_accounts_master",
        "idx_availability_account_master_id_unique",
      ],
      ["cost_centers_master", "idx_cost_center_master_id_unique"],
    ]) {
      const exists = await db
        .listCollections({ name: collectionName }, { nameOnly: true })
        .hasNext()
      if (!exists) continue

      try {
        await db.collection(collectionName).dropIndex(indexName)
      } catch (error) {
        if (error?.codeName !== "IndexNotFound") throw error
      }
    }
  },
}
