// migrate-mongo does not revisit an applied filename when useFileHash is false.
// Keep the repair in a new migration so databases that already recorded
// 20261216120000 receive the compound cost-center index as well.
const originalMigration = require("./20261216120000-add-financial-master-unique-indexes.js")

module.exports = {
  /**
   * Re-run the idempotent repair for databases where the original migration
   * was already recorded or stopped after a partial schema change.
   *
   * @param db {import('mongodb').Db}
   * @param client {import('mongodb').MongoClient}
   * @returns {Promise<void>}
   */
  async up(db, client) {
    await originalMigration.up(db, client)
  },

  /**
   * The data cleanup is intentionally not rolled back automatically. The
   * backup collection documented by the original migration remains available
   * for an operator-led recovery.
   *
   * @param db {import('mongodb').Db}
   * @param client {import('mongodb').MongoClient}
   * @returns {Promise<void>}
   */
  async down(db, client) {},
}
