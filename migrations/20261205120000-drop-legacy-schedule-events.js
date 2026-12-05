module.exports = {
  /**
   * The Schedule module was fully replaced. Drop the legacy collection so the
   * new single-event model starts clean, without migrating recurrence data.
   *
   * @param db {import('mongodb').Db}
   * @returns {Promise<void>}
   */
  async up(db) {
    const collections = await db
      .listCollections({ name: "schedule_events" })
      .toArray()

    if (collections.length > 0) {
      await db.collection("schedule_events").drop()
    }
  },

  async down() {
    // Destructive one-way migration: legacy schedule data is intentionally lost.
  },
}
