const COLLECTION = "availability_accounts"
const readOptions = {
  readPreference: "primary",
  readConcern: { level: "majority" },
  projection: { _id: 1 },
}

function validTimestamp(field) {
  // Inspect the actual BSON field type (not array elements). JS Date can
  // represent only the finite range [-8.64e15, 8.64e15] milliseconds.
  return {
    $cond: [
      { $eq: [{ $type: field }, "date"] },
      {
        $and: [
          { $gte: [field, new Date(-8640000000000000)] },
          { $lte: [field, new Date(8640000000000000)] },
        ],
      },
      { $in: [{ $type: field }, ["missing", "null"]] },
    ],
  }
}

const valid = {
  $and: [validTimestamp("$lastUpdate"), validTimestamp("$lastMove")],
}

const needsMigration = {
  $or: [
    { $eq: [{ $type: "$lastUpdate" }, "missing"] },
    {
      $and: [
        { $eq: [{ $type: "$lastUpdate" }, "null"] },
        { $eq: [{ $type: "$lastMove" }, "date"] },
      ],
    },
  ],
}

module.exports = {
  async up(db) {
    const collection = db.collection(COLLECTION)
    // Abort preflight before touching any document if either field is invalid.
    if (await collection.findOne({ $expr: { $not: [valid] } }, readOptions)) {
      throw new Error(
        "Invalid availability account timestamp; migration aborted"
      )
    }

    // The pipeline evaluates the current state atomically per document.
    // Preserve a canonical timestamp even if a financial write arrives
    // after preflight. The old and current writers used different semantics;
    // chronological max is not a valid reconciliation.
    await collection.updateMany(
      { $expr: { $and: [valid, needsMigration] } },
      [
        {
          $set: {
            lastUpdate: {
              $cond: [
                { $eq: [{ $type: "$lastUpdate" }, "date"] },
                "$lastUpdate",
                {
                  $cond: [
                    { $eq: [{ $type: "$lastMove" }, "date"] },
                    "$lastMove",
                    null,
                  ],
                },
              ],
            },
          },
        },
      ],
      { writeConcern: { w: "majority", journal: true, wtimeoutMS: 5000 } }
    )

    if (
      await collection.findOne(
        { $expr: { $or: [{ $not: [valid] }, needsMigration] } },
        readOptions
      )
    ) {
      throw new Error("Availability account timestamp migration incomplete")
    }
  },

  async down() {
    // The backfill preserves legacy history, but cannot distinguish copied
    // values from later canonical writes or originally missing from null.
    // A code rollback must not undo a committed financial movement.
    throw new Error(
      "Availability account timestamp migration is irreversible; restore a verified backup if required"
    )
  },
}
