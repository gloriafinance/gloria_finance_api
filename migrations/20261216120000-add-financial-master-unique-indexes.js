const COST_CENTER_COLLECTION = "cost_centers_master"
const COST_CENTER_INDEX = "idx_cost_center_master_id_unique"
const COST_CENTER_BACKUP_COLLECTION = "cost_centers_master_migration_backup"
const AVAILABILITY_COLLECTION = "availability_accounts_master"
const AVAILABILITY_INDEX = "idx_availability_account_master_id_unique"

const canonicalize = (value) => {
  if (value instanceof Date) {
    return { $date: value.toISOString() }
  }

  if (value === null || typeof value !== "object") {
    return value
  }

  if (value._bsontype) {
    return { $type: value._bsontype, value: value.toString() }
  }

  if (Array.isArray(value)) {
    return value.map(canonicalize)
  }

  return Object.keys(value)
    .sort()
    .reduce((result, key) => {
      result[key] = canonicalize(value[key])
      return result
    }, {})
}

const comparablePeriodValue = (value) => {
  if (typeof value !== "string") return value

  const trimmed = value.trim()
  if (trimmed === "") return value

  const numericValue = Number(trimmed)
  return Number.isFinite(numericValue) ? numericValue : value
}

const comparableMaster = (document) => ({
  total: canonicalize(document.total),
  symbol: canonicalize(document.symbol),
  costCenter: canonicalize(document.costCenter),
  month: canonicalize(comparablePeriodValue(document.month)),
  year: canonicalize(comparablePeriodValue(document.year)),
  lastMove: canonicalize(document.lastMove),
})

const comparableString = (value) => JSON.stringify(canonicalize(value))

const collectionExists = async (db, collectionName) =>
  db.listCollections({ name: collectionName }, { nameOnly: true }).hasNext()

const indexes = async (collection) => collection.listIndexes().toArray()

const hasExactKey = (index, key) =>
  comparableString(index.key) === comparableString(key)

const isNumericPeriodValue = (value) =>
  value === undefined ||
  value === null ||
  typeof value === "number" ||
  (typeof value === "string" &&
    value.trim() !== "" &&
    Number.isFinite(Number(value.trim())))

const assertNormalizablePeriods = async (collection, collectionName) => {
  const cursor = collection.find(
    {
      $or: [{ month: { $exists: true } }, { year: { $exists: true } }],
    },
    { projection: { month: 1, year: 1 } }
  )

  for await (const document of cursor) {
    for (const field of ["month", "year"]) {
      if (!isNumericPeriodValue(document[field])) {
        throw new Error(
          `Cannot normalize ${collectionName}.${field} for document ${document._id}: expected a number or numeric string`
        )
      }
    }
  }
}

const duplicateGroups = async (collection) =>
  collection
    .aggregate([
      { $match: { costCenterMasterId: { $exists: true } } },
      {
        $group: {
          _id: {
            churchId: "$churchId",
            costCenterMasterId: "$costCenterMasterId",
          },
          ids: { $push: "$_id" },
          count: { $sum: 1 },
        },
      },
      { $match: { count: { $gt: 1 } } },
    ])
    .toArray()

const duplicatePlans = async (collection) => {
  const groups = await duplicateGroups(collection)
  const plans = []

  for (const group of groups) {
    const { churchId, costCenterMasterId } = group._id
    if (churchId === undefined || churchId === null) {
      throw new Error(
        `Cannot sanitize cost center master ${costCenterMasterId}: duplicate documents do not have a churchId`
      )
    }

    const documents = await collection
      .find({ _id: { $in: group.ids } })
      .toArray()
    const expected = comparableString(comparableMaster(documents[0]))

    if (
      documents.some(
        (document) => comparableString(comparableMaster(document)) !== expected
      )
    ) {
      throw new Error(
        `Cannot sanitize cost center master duplicate ${churchId}/${costCenterMasterId}: financial information differs`
      )
    }

    const orderedDocuments = [...documents].sort((left, right) => {
      const leftHasNumericPeriod =
        typeof left.month === "number" && typeof left.year === "number"
      const rightHasNumericPeriod =
        typeof right.month === "number" && typeof right.year === "number"

      if (leftHasNumericPeriod !== rightHasNumericPeriod) {
        return leftHasNumericPeriod ? -1 : 1
      }

      return String(left._id).localeCompare(String(right._id))
    })

    plans.push({
      churchId,
      costCenterMasterId,
      remove: orderedDocuments.slice(1),
    })
  }

  return plans
}

const backupAndRemoveDuplicates = async (db, plans) => {
  if (plans.length === 0) return

  const backupCollection = db.collection(COST_CENTER_BACKUP_COLLECTION)
  await backupCollection.createIndex(
    { sourceCollection: 1, sourceId: 1 },
    { unique: true, name: "idx_cost_centers_master_backup_source" }
  )

  const collection = db.collection(COST_CENTER_COLLECTION)
  for (const plan of plans) {
    for (const document of plan.remove) {
      await backupCollection.updateOne(
        {
          sourceCollection: COST_CENTER_COLLECTION,
          sourceId: document._id,
        },
        {
          $setOnInsert: {
            sourceCollection: COST_CENTER_COLLECTION,
            sourceId: document._id,
            document,
            backedUpAt: new Date(),
          },
        },
        { upsert: true }
      )

      await collection.deleteOne({ _id: document._id })
    }
  }
}

const normalizePeriods = async (collection) => {
  const cursor = collection.find(
    {
      $or: [{ month: { $type: "string" } }, { year: { $type: "string" } }],
    },
    { projection: { month: 1, year: 1 } }
  )

  for await (const document of cursor) {
    const update = {}
    for (const field of ["month", "year"]) {
      if (typeof document[field] === "string") {
        update[field] = Number(document[field].trim())
      }
    }

    if (Object.keys(update).length > 0) {
      await collection.updateOne({ _id: document._id }, { $set: update })
    }
  }
}

const assertNoDuplicates = async (db, collectionName, field) => {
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

const ensureAvailabilityIndex = async (db) => {
  if (!(await collectionExists(db, AVAILABILITY_COLLECTION))) return

  const collection = db.collection(AVAILABILITY_COLLECTION)
  const existing = await indexes(collection)
  const desired = existing.find(
    (index) =>
      index.name === AVAILABILITY_INDEX &&
      index.unique === true &&
      hasExactKey(index, { availabilityAccountMasterId: 1 })
  )

  if (desired) return

  await assertNoDuplicates(
    db,
    AVAILABILITY_COLLECTION,
    "availabilityAccountMasterId"
  )

  const conflictingNamedIndex = existing.find(
    (index) => index.name === AVAILABILITY_INDEX
  )
  if (conflictingNamedIndex) {
    await collection.dropIndex(conflictingNamedIndex.name)
  }

  await collection.createIndex(
    { availabilityAccountMasterId: 1 },
    {
      unique: true,
      name: AVAILABILITY_INDEX,
      partialFilterExpression: {
        availabilityAccountMasterId: { $exists: true },
      },
    }
  )
}

const isDesiredCostCenterIndex = (index) =>
  index.name === COST_CENTER_INDEX &&
  index.unique === true &&
  hasExactKey(index, { churchId: 1, costCenterMasterId: 1 }) &&
  comparableString(index.partialFilterExpression) ===
    comparableString({ costCenterMasterId: { $exists: true } })

const isGlobalCostCenterUniqueIndex = (index) =>
  index.unique === true && hasExactKey(index, { costCenterMasterId: 1 })

const ensureCostCenterIndex = async (db) => {
  if (!(await collectionExists(db, COST_CENTER_COLLECTION))) return

  const collection = db.collection(COST_CENTER_COLLECTION)
  const existing = await indexes(collection)

  if (!existing.some(isDesiredCostCenterIndex)) {
    const namedIndex = existing.find(
      (index) => index.name === COST_CENTER_INDEX
    )
    if (namedIndex && !isGlobalCostCenterUniqueIndex(namedIndex)) {
      throw new Error(
        `Cannot replace ${COST_CENTER_INDEX}: an incompatible index with that name exists`
      )
    }

    for (const index of existing.filter(isGlobalCostCenterUniqueIndex)) {
      await collection.dropIndex(index.name)
    }

    await collection.createIndex(
      { churchId: 1, costCenterMasterId: 1 },
      {
        unique: true,
        name: COST_CENTER_INDEX,
        partialFilterExpression: {
          costCenterMasterId: { $exists: true },
        },
      }
    )
    return
  }

  for (const index of existing.filter(isGlobalCostCenterUniqueIndex)) {
    await collection.dropIndex(index.name)
  }
}

module.exports = {
  /**
   * Sanea maestros equivalentes, normaliza períodos y reemplaza el índice
   * global de centros de costo por el índice aislado por iglesia.
   *
   * @param db {import('mongodb').Db}
   * @param client {import('mongodb').MongoClient}
   * @returns {Promise<void>}
   */
  async up(db, client) {
    const hasCostCenterCollection = await collectionExists(
      db,
      COST_CENTER_COLLECTION
    )
    const hasAvailabilityCollection = await collectionExists(
      db,
      AVAILABILITY_COLLECTION
    )

    if (hasAvailabilityCollection) {
      const availabilityCollection = db.collection(AVAILABILITY_COLLECTION)
      await assertNormalizablePeriods(
        availabilityCollection,
        AVAILABILITY_COLLECTION
      )
      await assertNoDuplicates(
        db,
        AVAILABILITY_COLLECTION,
        "availabilityAccountMasterId"
      )
    }

    if (hasCostCenterCollection) {
      const costCenterCollection = db.collection(COST_CENTER_COLLECTION)
      await assertNormalizablePeriods(
        costCenterCollection,
        COST_CENTER_COLLECTION
      )

      const plans = await duplicatePlans(costCenterCollection)
      await backupAndRemoveDuplicates(db, plans)
      await normalizePeriods(costCenterCollection)
    }

    if (hasAvailabilityCollection) {
      const availabilityCollection = db.collection(AVAILABILITY_COLLECTION)
      await normalizePeriods(availabilityCollection)
    }

    await ensureAvailabilityIndex(db)
    await ensureCostCenterIndex(db)
  },

  /**
   * El saneamiento no se revierte automáticamente. Los documentos retirados
   * quedan en cost_centers_master_migration_backup para recuperación manual.
   *
   * @param db {import('mongodb').Db}
   * @param client {import('mongodb').MongoClient}
   * @returns {Promise<void>}
   */
  async down(db, client) {
    for (const [collectionName, indexName] of [
      [AVAILABILITY_COLLECTION, AVAILABILITY_INDEX],
      [COST_CENTER_COLLECTION, COST_CENTER_INDEX],
    ]) {
      if (!(await collectionExists(db, collectionName))) continue

      try {
        await db.collection(collectionName).dropIndex(indexName)
      } catch (error) {
        if (error?.codeName !== "IndexNotFound") throw error
      }
    }
  },
}
