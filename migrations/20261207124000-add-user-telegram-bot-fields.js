module.exports = {
  /**
   * Backfills `isTelegramBotConnected: false` on existing `bk_users` documents
   * and creates partial unique indexes on `telegramId` and `telegramChatId`
   * to enforce a strict 1:1 mapping between Gloria ERP users and Telegram users.
   *
   * @param db {import('mongodb').Db}
   * @returns {Promise<void>}
   */
  async up(db) {
    const exists = await db
      .listCollections({ name: "bk_users" }, { nameOnly: true })
      .hasNext()
    if (!exists) {
      return
    }

    const collection = db.collection("bk_users")

    await collection.updateMany(
      { isTelegramBotConnected: { $exists: false } },
      { $set: { isTelegramBotConnected: false } }
    )

    await collection.createIndex(
      { telegramId: 1 },
      {
        unique: true,
        name: "idx_bk_users_telegram_id_unique",
        partialFilterExpression: {
          telegramId: { $type: "string" },
        },
      }
    )

    await collection.createIndex(
      { telegramChatId: 1 },
      {
        unique: true,
        name: "idx_bk_users_telegram_chat_id_unique",
        partialFilterExpression: {
          telegramChatId: { $type: "string" },
        },
      }
    )
  },

  /**
   * @param db {import('mongodb').Db}
   * @returns {Promise<void>}
   */
  async down(db) {
    const exists = await db
      .listCollections({ name: "bk_users" }, { nameOnly: true })
      .hasNext()
    if (!exists) {
      return
    }

    const collection = db.collection("bk_users")

    await collection
      .dropIndex("idx_bk_users_telegram_id_unique")
      .catch(() => undefined)
    await collection
      .dropIndex("idx_bk_users_telegram_chat_id_unique")
      .catch(() => undefined)

    await collection.updateMany(
      {},
      {
        $unset: {
          isTelegramBotConnected: "",
          telegramId: "",
          telegramChatId: "",
        },
      }
    )
  },
}
