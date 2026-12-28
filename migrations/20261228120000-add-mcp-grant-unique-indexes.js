const COLLECTION = "mcp_grants"
const GRANT_INDEX = "idx_mcp_grant_id_unique"
const LIVE_INDEX = "idx_mcp_grant_live_binding_unique"
const WRITE_CONCERN = { w: "majority", journal: true, wtimeoutMS: 5000 }

async function up(db) {
  const collection = db.collection(COLLECTION)
  await collection.createIndex(
    { grantId: 1 },
    { name: GRANT_INDEX, unique: true, writeConcern: WRITE_CONCERN }
  )
  await collection.createIndex(
    { userId: 1, churchId: 1, clientId: 1 },
    {
      name: LIVE_INDEX,
      unique: true,
      writeConcern: WRITE_CONCERN,
      partialFilterExpression: { status: { $in: ["PENDING", "ACTIVE"] } },
    }
  )
}

async function down(db) {
  if (!(await db.listCollections({ name: COLLECTION }).hasNext())) return
  const collection = db.collection(COLLECTION)
  const indexes = await collection.listIndexes().toArray()
  for (const name of [LIVE_INDEX, GRANT_INDEX]) {
    if (indexes.some((index) => index.name === name)) {
      await collection.dropIndex(name)
    }
  }
}

module.exports = { up, down }
