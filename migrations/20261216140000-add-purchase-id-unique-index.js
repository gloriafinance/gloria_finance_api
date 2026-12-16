const INDEX_NAME = "idx_purchaseId_unique"

async function assertNoDuplicatePurchaseIds(collection) {
  const duplicate = await collection
    .aggregate([
      { $group: { _id: "$purchaseId", count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $limit: 1 },
    ])
    .next()

  if (duplicate) {
    throw new Error(
      `Cannot create ${INDEX_NAME}: duplicate purchaseId ${String(duplicate._id)}`
    )
  }
}

async function collectionExists(db) {
  return db
    .listCollections({ name: "purchases" }, { nameOnly: true })
    .hasNext()
}

async function up(db) {
  const collection = db.collection("purchases")
  if (!(await collectionExists(db))) {
    await collection.createIndex(
      { purchaseId: 1 },
      { unique: true, name: INDEX_NAME }
    )
    return
  }

  const indexes = await collection.listIndexes().toArray()
  const current = indexes.find((index) => index.name === INDEX_NAME)

  if (current) {
    if (
      !current.unique ||
      JSON.stringify(current.key) !== JSON.stringify({ purchaseId: 1 })
    ) {
      throw new Error(
        `Existing index ${INDEX_NAME} has an incompatible definition`
      )
    }
    return
  }

  await assertNoDuplicatePurchaseIds(collection)
  await collection.createIndex(
    { purchaseId: 1 },
    { unique: true, name: INDEX_NAME }
  )
}

async function down(db) {
  const collection = db.collection("purchases")
  if (!(await collectionExists(db))) {
    return
  }

  const indexes = await collection.listIndexes().toArray()
  if (indexes.some((index) => index.name === INDEX_NAME)) {
    await collection.dropIndex(INDEX_NAME)
  }
}

module.exports = { up, down }
