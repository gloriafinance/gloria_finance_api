const PAID = "PAID"

const toCents = (amount) => Math.round(Number(amount) * 100)
const fromCents = (cents) => cents / 100

const roundMoney = (value) =>
  value === undefined || value === null ? value : fromCents(toCents(value))

const normalizeInstallment = (installment) => {
  const normalized = { ...installment }

  for (const field of ["amount", "amountPaid", "amountPending"]) {
    normalized[field] = roundMoney(normalized[field])
  }

  return normalized
}

module.exports = {
  /**
   * Reconcilia el saldo de las cuentas por pagar con su cronograma de parcelas.
   *
   * Hasta esta versión el saldo de la cuenta se acumulaba por separado del
   * cronograma, así que los pagos con centavos o los sobrepagos históricos
   * dejaron cuentas en `PARTIAL` con todas las parcelas en `PAID`. Aquí se
   * normaliza el dinero a centavos y se liquida la cuenta cuando no queda
   * ninguna parcela pendiente.
   *
   * @param db {import('mongodb').Db}
   * @param client {import('mongodb').MongoClient}
   * @returns {Promise<void>}
   */
  async up(db, client) {
    const collectionExists = await db
      .listCollections({ name: "accounts_payable" }, { nameOnly: true })
      .hasNext()

    if (!collectionExists) {
      return
    }

    const collection = db.collection("accounts_payable")
    const accounts = await collection
      .find(
        {},
        {
          projection: {
            amountTotal: 1,
            amountPaid: 1,
            amountPending: 1,
            installments: 1,
          },
        }
      )
      .toArray()

    for (const account of accounts) {
      const update = {}
      const persistedInstallments = Array.isArray(account.installments)
        ? account.installments
        : []

      for (const field of ["amountTotal", "amountPaid", "amountPending"]) {
        const normalized = roundMoney(account[field])
        if (normalized !== account[field]) {
          update[field] = normalized
        }
      }

      const installments = persistedInstallments.map(normalizeInstallment)
      const installmentsChanged = installments.some(
        (installment, index) =>
          installment.amount !== persistedInstallments[index].amount ||
          installment.amountPaid !== persistedInstallments[index].amountPaid ||
          installment.amountPending !== persistedInstallments[index].amountPending
      )

      if (installmentsChanged) {
        update.installments = installments
      }

      const amountPending = update.amountPending ?? account.amountPending
      const everyInstallmentPaid =
        installments.length > 0 && installments.every((i) => i.status === PAID)

      if (everyInstallmentPaid || amountPending === 0) {
        update.status = PAID
        update.amountPending = 0
      }

      if (Object.keys(update).length === 0) {
        continue
      }

      await collection.updateOne({ _id: account._id }, { $set: update })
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
