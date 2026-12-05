module.exports = {
  /**
   * The Schedule module was fully replaced. Drop the legacy collection and
   * create the indexes required by the new single-event model.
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

    const collection = db.collection("schedule_events")

    await collection.createIndex(
      { churchId: 1, scheduleId: 1 },
      { unique: true, background: true, name: "idx_schedule_church_id" }
    )
    await collection.createIndex(
      { churchId: 1, startsAt: 1 },
      { background: true, name: "idx_schedule_church_starts_at" }
    )
    await collection.createIndex(
      { churchId: 1, status: 1, startsAt: 1 },
      { background: true, name: "idx_schedule_church_status_starts_at" }
    )
    await collection.createIndex(
      { churchId: 1, type: 1, visibility: 1, status: 1 },
      { background: true, name: "idx_schedule_filters" }
    )
    await collection.createIndex(
      { status: 1, startsAt: 1 },
      { background: true, name: "idx_schedule_status_starts_at" }
    )
  },

  async down() {
    // Destructive one-way migration: legacy schedule data is intentionally lost.
  },
}
