const COLLECTION = "mcp_authorization_attempts"
const WRITE_CONCERN = { w: "majority", journal: true, wtimeoutMS: 5000 }
const indexes = [
  [{ attemptId: 1 }, { unique: true, name: "idx_mcp_attempt_id" }],
  [{ "binding.userId": 1, "binding.churchId": 1, clientId: 1, status: 1, expiresAt: 1 }, { name: "idx_mcp_attempt_expiry_binding" }],
  [{ purgeAt: 1 }, { expireAfterSeconds: 0, name: "idx_mcp_attempt_terminal_ttl" }],
]
async function up(db) {
  for (const [key, options] of indexes) {
    await db.collection(COLLECTION).createIndex(key, { ...options, writeConcern: WRITE_CONCERN })
  }
}
async function down(db) {
  if (!(await db.listCollections({ name: COLLECTION }).hasNext())) return
  const collection = db.collection(COLLECTION)
  const actual = await collection.listIndexes().toArray()
  for (const [, options] of indexes) {
    if (actual.some(index => index.name === options.name)) await collection.dropIndex(options.name)
  }
}
module.exports = { up, down }
