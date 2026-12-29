const COLLECTION = "mcp_grants"
const OLD_INDEX = "idx_mcp_grant_live_binding_unique"
const NEW_INDEX = "idx_mcp_grant_live_binding_status_unique"
const WRITE_CONCERN = { w: "majority", journal: true, wtimeoutMS: 5000 }
const PARTIAL_FILTER = { status: { $in: ["PENDING", "ACTIVE"] } }

async function up(db) {
  const collection = db.collection(COLLECTION)
  // The original index remains until the new invariant is durable. No grant
  // is deleted, modified or reactivated during the index migration.
  await collection.createIndex(
    { userId: 1, churchId: 1, clientId: 1, status: 1 },
    {
      name: NEW_INDEX,
      unique: true,
      partialFilterExpression: PARTIAL_FILTER,
      writeConcern: WRITE_CONCERN,
    }
  )
  const indexes = await collection.listIndexes().toArray()
  if (indexes.some((index) => index.name === OLD_INDEX))
    await collection.dropIndex(OLD_INDEX, { writeConcern: WRITE_CONCERN })
}

async function down(db) {
  if (!(await db.listCollections({ name: COLLECTION }).hasNext())) return
  const collection = db.collection(COLLECTION)
  // If an ACTIVE and PENDING currently coexist, building the stricter old
  // index intentionally fails. Keep the new index and all grant documents;
  // resolve the pending interaction before retrying the rollback.
  await collection.createIndex(
    { userId: 1, churchId: 1, clientId: 1 },
    {
      name: OLD_INDEX,
      unique: true,
      partialFilterExpression: PARTIAL_FILTER,
      writeConcern: WRITE_CONCERN,
    }
  )
  const indexes = await collection.listIndexes().toArray()
  if (indexes.some((index) => index.name === NEW_INDEX))
    await collection.dropIndex(NEW_INDEX, { writeConcern: WRITE_CONCERN })
}

module.exports = { up, down }
