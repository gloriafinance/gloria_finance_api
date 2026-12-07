/**
 * Enlaza las contribuciones históricas con el ingreso que liquidaron.
 *
 * Antes de esta versión el ingreso no guardaba la referencia del pago del
 * proveedor y la contribución no guardaba `financialRecordId`. La única llave
 * determinista entre ambos documentos es el comprobante: el ingreso lo persiste
 * como `voucher` y la contribución como `bankTransferReceipt`, y ambos apuntan
 * a la misma clave de almacenamiento generada por pago.
 *
 * La migración es idempotente y conservadora:
 * - solo procesa contribuciones sin `financialRecordId`;
 * - solo enlaza cuando existe exactamente un ingreso candidato;
 * - no enlaza un ingreso que ya esté reclamado por otra contribución.
 *
 * Los ingresos históricos NO reciben `bankingExternalReference`: ese dato (el
 * `providerPaymentId` de Asaas) nunca se almacenó en este servicio y no se puede
 * reconstruir desde el comprobante ni desde el `financialRecordId`, que se
 * deriva del id del evento del webhook. Por eso las devoluciones de pagos
 * anteriores a esta versión no se pueden correlacionar automáticamente y
 * requieren conciliación manual con el proveedor.
 */
const CHUNK_SIZE = 500

const keyOf = (churchId, voucher) => `${churchId}\u0000${voucher}`

const chunk = (values, size) => {
  const chunks = []
  for (let index = 0; index < values.length; index += size) {
    chunks.push(values.slice(index, index + size))
  }
  return chunks
}

module.exports = {
  /**
   * @param db {import('mongodb').Db}
   * @param client {import('mongodb').MongoClient}
   * @returns {Promise<void>}
   */
  async up(db, client) {
    const collections = await db
      .listCollections(
        { name: { $in: ["financial_records", "contributions"] } },
        { nameOnly: true }
      )
      .toArray()

    if (collections.length !== 2) {
      return
    }

    const incomeCollection = db.collection("financial_records")
    const contributionCollection = db.collection("contributions")

    const contributions = await contributionCollection
      .find(
        {
          financialRecordId: { $exists: false },
          churchId: { $type: "string" },
          bankTransferReceipt: { $type: "string", $nin: [""] },
        },
        {
          projection: {
            _id: 0,
            contributionId: 1,
            churchId: 1,
            bankTransferReceipt: 1,
          },
        }
      )
      .toArray()

    if (!contributions.length) {
      return
    }

    const contributionsByKey = new Map()
    for (const contribution of contributions) {
      const key = keyOf(contribution.churchId, contribution.bankTransferReceipt)
      const group = contributionsByKey.get(key) ?? []
      group.push(contribution)
      contributionsByKey.set(key, group)
    }

    const vouchers = [
      ...new Set(contributions.map((c) => c.bankTransferReceipt)),
    ]

    const incomesByKey = new Map()
    for (const voucherChunk of chunk(vouchers, CHUNK_SIZE)) {
      const incomes = await incomeCollection
        .find(
          { type: "INCOME", voucher: { $in: voucherChunk } },
          {
            projection: {
              _id: 0,
              churchId: 1,
              voucher: 1,
              financialRecordId: 1,
            },
          }
        )
        .toArray()

      for (const income of incomes) {
        if (!income.financialRecordId) continue
        const key = keyOf(income.churchId, income.voucher)
        const group = incomesByKey.get(key) ?? []
        group.push(income)
        incomesByKey.set(key, group)
      }
    }

    for (const [key, group] of contributionsByKey) {
      // Ambiguous receipts are left untouched: guessing the income could
      // refund the wrong payment.
      if (group.length !== 1) continue

      const incomes = incomesByKey.get(key) ?? []
      if (incomes.length !== 1) continue

      const financialRecordId = incomes[0].financialRecordId

      const alreadyLinked = await contributionCollection.findOne(
        { financialRecordId },
        { projection: { _id: 1 } }
      )

      if (alreadyLinked) continue

      await contributionCollection.updateOne(
        {
          contributionId: group[0].contributionId,
          financialRecordId: { $exists: false },
        },
        { $set: { financialRecordId } }
      )
    }
  },

  /**
   * Reparación de datos: no se revierte automáticamente.
   *
   * @param db {import('mongodb').Db}
   * @param client {import('mongodb').MongoClient}
   * @returns {Promise<void>}
   */
  async down(db, client) {},
}
