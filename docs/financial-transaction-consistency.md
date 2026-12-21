# Consistencia transaccional del núcleo financiero

Este documento describe el refactor que convierte el registro financiero y sus efectos contables en una unidad de trabajo MongoDB consistente.

## 1. Arquitectura anterior

En `main` la creación y actualización de un registro financiero escribía primero `financial_records` y después publicaba trabajos BullMQ independientes:

```text
CreateFinancialRecordJob / UpdateFinancialRecord
  ├─ financialRecordRepository.upsert(record)
  ├─ DispatchUpdateAvailabilityAccountBalance
  │    ├─ UpdateAvailabilityAccountBalanceJob
  │    │    ├─ read account -> increase/decreaseBalance -> upsert (read-modify-write)
  │    │    └─ UpdateAvailabilityAccountMaster (read-modify-write)
  │    ├─ MovementBankRecordJob
  │    └─ DispatchUpdateCostCenterMaster
  │         └─ UpdateCostCenterMasterJob (read-modify-write)
  └─ post-commit dispatch (CancelFinancialRecord / CreateInternalTransfer)
```

Consecuencias:

- El registro financiero podía persistir sin sus efectos si fallaba la publicación o el worker.
- Los acumuladores se actualizaban con lectura-modificación-escritura y podían perder importes concurrentes.
- El periodo de los maestros se calculaba con la fecha de ejecución del worker (o el mes del sistema) en lugar del periodo contable de la operación.
- Un reproceso podía duplicar saldos, movimientos o maestros.
- Las transferencias internas y cancelaciones escribían registros en una transacción, pero aplicaban saldos fuera de ella.
- La conciliación bancaria actualizaba el extracto y dejaba la actualización del registro financiero en una cola.

## 2. Arquitectura nueva

El núcleo financiero usa `DatabaseTransaction.run()` y el soporte transaccional de `@abejarano/ts-mongodb-criteria`. Cada repositorio participante recibe la misma sesión MongoDB (`MongoTransaction`).

```text
Application use case (dueño de la operación)
  └─ DatabaseTransaction.run(async (tx) => {
       await financialRecordRepository.upsert(record, tx)
       await createFinancialRecordEffects.applyRealization(record, account, tx)
     })
```

`ApplyFinancialRecordEffects` reutiliza cuatro casos de uso pequeños y explícitos:

- `UpdateAvailabilityAccountBalance`: `$inc` sobre `availability_accounts.balance`.
- `UpdateAvailabilityAccountMaster`: upsert atómico con `$inc` sobre `totalInput` o `totalOutput`.
- `UpdateCostCenterMaster`: upsert atómico con `$inc` sobre `cost_centers_master.total`.
- `RegisterBankMovement`: lectura del banco y creación de `MovementBank` con la misma sesión.

No hay `Promise.all()` dentro de transacciones. Los archivos y llamadas externas (subida/borrado de voucher, receipt bancario, notificaciones) se ejecutan fuera de la transacción.

## 3. Límites transaccionales por operación

| Operación                                                                                                    | Escrituras dentro de la misma transacción                                                                                                                           | Fuera de la transacción                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Registro financiero manual (`FinancialRecord.controller → CreateFinancialRecordJob → CreateFinancialRecord`) | `financial_records`, saldo, maestro de disponibilidad, centro de costo, movimiento bancario                                                                         | Subida del voucher; el controller elimina únicamente el `uploadedVoucher` de la petición si la transacción falla y la operación no fue confirmada |
| Reprocesar `CreateFinancialRecordJob` / `UpdateFinancialRecordJob`                                           | Registro + efectos / estado + efectos                                                                                                                               | El worker no elimina vouchers: los conserva para reintentos o operaciones confirmadas                                                             |
| Transferencia interna (`CreateInternalTransfer`)                                                             | Dos `financial_records`, saldos, maestros de disponibilidad, movimientos bancarios                                                                                  | —                                                                                                                                                 |
| Reversión de transferencia (`ReverseInternalTransfer`)                                                       | Dos cancelaciones (registros `VOID`, reversiones, efectos de ambos lados)                                                                                           | —                                                                                                                                                 |
| Cancelación (`CancelFinancialRecord`)                                                                        | Registro `REVERSAL`, registro original `VOID`, saldo, maestros, centro de costo, movimiento bancario, contribución reembolsada si aplica                            | Evento `PurchasesEvent` de borrado de compra si aplica (proyección/cascada histórica)                                                             |
| Compra en efectivo/banco (`RecordPurchase`)                                                                  | `purchases` + registro financiero + efectos                                                                                                                         | Archivo de factura subido por el controller                                                                                                       |
| Compra a crédito (`RegisterCreditPurchases`)                                                                 | Cuenta por pagar + compra                                                                                                                                           | —                                                                                                                                                 |
| Liquidación de cuenta por pagar (`PayAccountPayable`)                                                        | Actualización de cuenta por pagar + registro financiero + efectos                                                                                                   | Subida/borrado de voucher; evento `PurchasesEvent` de proyección de compra                                                                        |
| Liquidación de cuenta por cobrar (`PayAccountReceivable`)                                                    | Actualización de cuentas por cobrar/parcelas + registro financiero + efectos                                                                                        | Subida/borrado de voucher                                                                                                                         |
| Cambio de estado de contribución (`UpdateContributionStatus`)                                                | Contribución + registro financiero + efectos (o liquidación de cuenta por cobrar)                                                                                   | —                                                                                                                                                 |
| Webhook de pago recibido (`ProcessAsaasTransaction`)                                                         | Contribución + registro financiero + efectos / o liquidación de cuenta por cobrar + contribución + registro                                                         | Descarga/almacenamiento de comprobante; notificación Socket.IO                                                                                    |
| Conciliación bancaria automática/manual (`BankStatementReconciler`, `LinkBankStatementToFinancialRecord`)    | `bank_statements` + estado del registro financiero + efectos de realización                                                                                         | Notificaciones del job de importación                                                                                                             |
| Pago recurrente confirmado / registro manual                                                                 | El `CreateFinancialRecordJob` ejecuta registro + efectos + cierre de `currentPayment` en una transacción; la reserva/confirmación bancaria previa conserva su flujo | Llamadas al proveedor bancario, notificaciones, voucher                                                                                           |

### Periodo contable

`resolveAccountingPeriod(date, recurringCompetence)` determina el periodo explícitamente:

- Si existe `recurringCompetence` (`YYYY-MM`), se usa ese periodo.
- Si no, se usa el año/mes UTC de la fecha contable de la operación (`date` del registro, fecha de transferencia o fecha de cancelación para sus efectos de reversión).
- Los maestros de disponibilidad y centro de costo usan ese periodo en su identidad (`month-year-...`) y en sus campos `month`/`year`.
- La reconstrucción de maestros aplica la misma regla de periodo contable en su agregación (usando `recurringCompetence` válida cuando existe y, en caso contrario, la fecha UTC del registro), por lo que un pago recurrente cuya fecha de pago difiere de su competencia se reconstruye en el periodo de la competencia y no en el de la fecha de pago.
- El `lastMove` del centro de costo usa la fecha contable de la operación (no la fecha de ejecución del worker).

### Idempotencia de reejecución

Se reutilizan identidades existentes:

- `CreateFinancialRecord` consulta dentro de la transacción si ya existe `financialRecordId` antes de crear el registro y aplicar efectos. Una reejecución después de commit devuelve el registro existente sin reaplicar nada.
- `UpdateFinancialRecord` relee el registro persistido dentro de la transacción y calcula la transición real desde su estado almacenado. Si el estado ya es el estado objetivo, no vuelve a aplicar efectos. Una transición `PENDING → CLEARED/RECONCILED` aplica efectos exactamente una vez.
- `CancelFinancialRecord` no vuelve a crear reversión ni efectos si el registro ya está `VOID`. Para cancelaciones bancarias ya aplicadas sigue reembolsando la contribución de forma idempotente (`OnlineContributions.refund()`).
- Las llaves únicas existentes (`financialRecordId`, `recurringPaymentId`, etc.) siguen protegiendo identidades; se agregan índices únicos para los maestros atómicos.

### Registro EXPENSE desde Telegram

El registro documental de gastos reutiliza `CreateFinancialRecord` y sus efectos
transaccionales. La identidad determinística se forma con iglesia, sesión y la
operación `EXPENSE`; una reejecución equivalente devuelve el registro existente
sin volver a aplicar saldos, maestros o movimientos bancarios. La equivalencia
solo considera los datos financieros esenciales, no la descripción, el voucher,
el origen ni el usuario creador. La recuperación solo acepta registros
liquidados (`CLEARED` o `RECONCILED`); los registros `PENDING` o `VOID` requieren
resolución explícita.

El contrato documental vigente, incluyendo la extracción `date`, `currency` y
`amount`, está definido por `schemas/request.schema.json` y
`schemas/response.schema.json` de Gloria Assistance. EXPENSE usa
conceptos `OUTGO`, exige un único comprobante de imagen y mantiene la validación
de iglesia, catálogo y período antes de crear el registro. El worker de Telegram
continúa sin habilitar EXPENSE.

## 4. Workers y dispatchers eliminados

Se eliminó la publicación y el registro de colas de:

- `UpdateAvailabilityAccountBalanceJob`
- `UpdateCostCenterMasterJob`
- `MovementBankRecordJob`

Y el código sin consumidores:

- `DispatchUpdateAvailabilityAccountBalance`
- `DispatchUpdateCostCenterMaster`
- `DispatchUpdateStatusFinancialRecord`
- `MovementBankRecord.job.ts`
- `UpdateAvailabilityAccountBalance.job.ts`
- `UpdateCostCenterMaster.job.ts`
- Entradas de `QueueName` asociadas

Se conservaron como puntos de entrada:

- `CreateFinancialRecordJob`: ahora delega a `CreateFinancialRecord`, que ejecuta registro + efectos en una transacción. Sigue siendo el contrato asíncrono usado por pagos recurrentes y el registro manual de recurrencias.
- `UpdateFinancialRecordJob`: ahora delega a `UpdateFinancialRecord`, que relee el estado persistido y ejecuta estado + efectos en una transacción. Se conserva registrado para compatibilidad con jobs existentes en cola.
- `DispatchCreateFinancialRecord`: se mantiene únicamente para el flujo asíncrono de pagos recurrentes; no publica trabajos de saldos/maestros.
- `PurchasesEvent`: se conserva para la proyección de compra al pagar una cuenta por pagar y para la cascada de borrado de compra al cancelar un registro financiero. No forma parte de la transacción financiera.

BullMQ no se eliminó del proyecto.

## 5. Componentes reutilizados

- `DatabaseTransaction.run()` / `MongoTransaction.run()`
- `FinanceRecord`, `AvailabilityAccount`, `AvailabilityAccountMaster`, `CostCenterMaster`, `MovementBank`, `OnlineContributions`
- Repositorios MongoDB existentes y `MongoRepository` de la librería
- `FinancialMonthValidator`
- `SearchAvailabilityAccount`
- `CreateFinancialRecordJob`, `UpdateFinancialRecordJob`
- `UpdateAvailabilityAccountMaster` (refactorizado a incremento atómico)
- Casos de uso de compras, cuentas por pagar/cobrar, contribuciones, recurrentes y conciliación bancaria existentes

## 6. Cambios en repositorios e índices

- `IAvailabilityAccountRepository.adjustBalance`: `$inc` sobre `balance` y `$set` de `lastUpdate`; falla con `AvailabilityAccountNotFound` si la cuenta no existe.
- `IAvailabilityAccountMasterRepository.incrementMovement`: upsert atómico con `$inc` de `totalInput`/`totalOutput`, `$setOnInsert` de los campos de identidad/periodo y del contador complementario en `0` (sin conflicto con el campo incrementado).
- `ICostCenterMasterRepository.incrementTotal`: upsert atómico con `$inc` de `total`, `$set` de `lastMove`, `$setOnInsert` de identidad/periodo.
- Todos los métodos personalizados usados dentro de transacciones aceptan `MongoTransaction` y lo pasan al driver (`findOne`, `updateOne`, `replaceOne`).
- `FinancialConfigurationMongoRepository.findCostCenterByCostCenterId`, `BankMongoRepository.findById`, `BankStatementMongoRepository.updateStatus`, `RecurringPaymentsMongoRepository.saveIfCurrentPaymentMatches` y los repositorios de configuración aceptan sesión.
- Migración `20261216120000-add-financial-master-unique-indexes.js`: crea de forma no destructiva (y falla explícitamente si encuentra duplicados, sin borrar datos) los índices únicos parciales:
  - `availability_accounts_master.availabilityAccountMasterId`
  - `cost_centers_master.costCenterMasterId`

## 7. Impacto sobre consumidores

- Controladores de registros financieros, transferencias, cancelaciones, compras, cuentas por pagar/cobrar, contribuciones y conciliación bancaria actualizan sus dependencias manuales a los nuevos casos de uso/fábrica de composición.
- `PayAccountPayable` y `PayAccountReceivable` ahora reciben `CreateFinancialRecord` y ejecutan la creación del registro dentro de su transacción; sus constructores ya no reciben `IQueueService` (PayAccountReceivable) o lo conservan solo para el evento de proyección de compra (PayAccountPayable). `PayAccountReceivable` verifica el `financialTransactionId` existente dentro de la transacción y valida iglesia, referencia de la cuenta por cobrar e importe antes de modificar cuotas o deuda; si no coincide, falla explícitamente.
- `ProcessAsaasTransaction` solo registra el historial de contribución cuando `PayAccountReceivable` confirma que procesó la liquidación; si el pago ya existía no duplica la contribución.
- `UpdateAvailabilityAccount` actualiza únicamente `accountName` y `active` con `$set` vía `IAvailabilityAccountRepository.updateAdminInfo`, sin rescribir `balance`.
- `FinancialRecord.controller` conserva el `uploadedVoucher` local de la petición y solo elimina ese archivo si falla la operación no confirmada; no borra vouchers recibidos en el body.
- `UpdateContributionStatus` recibe `CreateFinancialRecord` en lugar de `IQueueService`.
- `RecordPurchase` recibe `CreateFinancialRecord`; ya no despacha un job de registro.
- `BankStatementReconciler` y `LinkBankStatementToFinancialRecord` reciben `UpdateFinancialRecord` y ejecutan la conciliación en una transacción.
- `RegisterRecurringPaymentFinancialRecord` conserva el contrato de dispatch asíncrono con `jobId`, pero el job destino ya ejecuta registro + efectos atómicamente.

## 8. Procedimiento de despliegue seguro

No ejecutar este procedimiento automáticamente contra producción. Es una guía operativa.

### Antes del despliegue

1. Confirmar con operaciones que no hay despliegues concurrentes de workers.
2. Pausar nuevas publicaciones hacia las colas financieras:
   - `CreateFinancialRecordJob`
   - `UpdateFinancialRecordJob`
   - `UpdateAvailabilityAccountBalanceJob`
   - `UpdateCostCenterMasterJob`
   - `MovementBankRecordJob`
3. Esperar a que terminen los trabajos `active` de todas esas colas.
4. Drenar con la versión anterior cualquier trabajo `waiting`, `delayed` o `paused` de:
   - `UpdateAvailabilityAccountBalanceJob`
   - `UpdateCostCenterMasterJob`
   - `MovementBankRecordJob`
   - `CreateFinancialRecordJob`
   - `UpdateFinancialRecordJob`
     Esto garantiza que todo registro creado por la versión anterior tenga sus efectos aplicados antes del cambio y evita que un job viejo reaplique efectos sobre un registro ya procesado.
5. Revisar trabajos `failed`:
   - Exportar/archivar su payload e historial antes de tocarlos.
   - Si corresponden a operaciones que deben aplicarse, reencolarlos y procesarlos con la versión anterior mientras la ventana lo permita.
   - No borrar fallidos en bloque sin revisar.
6. Confirmar que las colas antiguas de saldos/maestros/movimiento bancario estén vacías (`active=0`, `waiting=0`, `delayed=0`, `failed=0`). No eliminar claves de Redis indiscriminadamente; cualquier limpieza debe limitarse a las colas nombradas anteriormente y después de verificar conteos/los respaldos del paso 5.
7. Ejecutar la migración de índices únicos (`bun run migrate` en el entorno correspondiente). Es no destructiva: si detecta duplicados, aborta con un mensaje claro; resolver los duplicados con una decisión operativa antes de reintentar.
8. Desplegar la nueva versión.
9. Reanudar el tráfico y verificar:
   - Que no se publiquen trabajos nuevos a las tres colas eliminadas.
   - Que `CreateFinancialRecordJob` / `UpdateFinancialRecordJob` procesen sus colas correctamente.
   - Que las operaciones de registro, transferencia, cancelación, compra, cuentas por pagar/cobrar y conciliación actualicen saldos/maestros una sola vez.

### Reconstrucción de maestros

Los métodos `rebuildAvailabilityAccountsMaster()` y `rebuildCostCentersMaster()` ejecutan la reconstrucción completa dentro de `DatabaseTransaction.run()`: la agregación inicial sobre `financial_records`, los upserts por identificador único y la eliminación de maestros obsoletos del periodo usan la misma sesión MongoDB. Ya no hacen `deleteMany` masivo seguido de `insertMany`: hacen upsert de los maestros vigentes y eliminan únicamente los documentos obsoletos del periodo dentro de la transacción (incluso si la agregación no devuelve registros). El filtro de periodo de la agregación usa el periodo contable derivado de `recurringCompetence` válida o, si no existe, del año/mes UTC de `date`, alineado con `resolveAccountingPeriod()`.

Los endpoints `/api/v1/finance/tools/rebuild/...` exigen además que el mes financiero esté **cerrado** mediante `FinancialMonthValidator.validateClosed` antes de despachar el job; un periodo abierto se rechaza sin encolar. Esta restricción administrativa se mantiene, pero la consistencia no depende exclusivamente de ella.

La librería `@abejarano/ts-mongodb-criteria` instalada delega `MongoTransaction.run()` en `session.withTransaction()` del driver `mongodb` 7.6.0, que reintenta con límite de tiempo los errores etiquetados como transitorios y reejecuta el callback completo (incluida la agregación) en cada intento. Se verificó contra MongoDB 9.0.9 que la creación concurrente de maestros inexistentes con upsert sobre el índice único produce `WriteConflict` con `TransientTransactionError` y es reintentada por el mecanismo nativo; los errores persistentes o no transitorios se propagan sin reintentos adicionales. No se agregaron locks ni bucles de reintento propios.

La identificación del maestro de centro de costo incluye la moneda (`month-year-costCenterId-symbol`) y agrupa por `costCenterId + symbol`; si un registro no tiene símbolo monetario suficiente, el rebuild falla antes de escribir en lugar de asumir `R$`.

### Rollback

- Antes de reanudar tráfico: volver a la versión anterior es seguro; las colas antiguas quedaron vacías y los índices únicos son compatibles.
- Después de que la nueva versión haya escrito operaciones: no se debe asumir que la versión anterior revertirá automáticamente los nuevos registros; cualquier rollback debe evaluarse con el equipo y no debe reencolar jobs secundarios para registros ya procesados por la nueva versión.

## 9. Resultados de pruebas

- Suite unitaria existente (`MONGO_URI=mongodb://127.0.0.1:1/none bun test`): **636 pass, 30 skip, 2 fail**. Los 2 fallos son preexistentes y ajenos al refactor (`CreateAvailabilityAccount.spec.ts` y `GetPublicChurchByToken.spec.ts`); el resto de la suite pasa.
- Suite de integración transaccional contra MongoDB real con replica set (`MONGO_TEST_URI=mongodb://127.0.0.1:27028/gloria_finance_tx_test?replicaSet=rs0 bun test test/Financial/integration/financialTransactionConsistency.integration.spec.ts`): **28 pass, 0 fail**. Cubre, además de los casos transaccionales, la reejecución idempotente de cuentas por cobrar, la actualización administrativa de cuentas de disponibilidad sin tocar saldo, el rebuild de centro de costo agrupado/identificado por moneda, el rechazo de rebuild sin moneda, la reconstrucción concurrente con operaciones financieras (escenario 10.000 + 500 + 500 = 11.000), operaciones concurrentes sobre maestros existentes, creación concurrente de maestros inexistentes, dos reconstrucciones simultáneas, rollback ante fallo de escritura, eliminación de obsoletos incluso con agregación vacía, y la reconstrucción por periodo contable de competencia recurrente (noviembre) sin incluirla en diciembre junto con un registro normal de diciembre.
- `bun run typecheck`: **TypeScript: no new errors against origin/main**.
- `bun run format:check`: **All matched files use Prettier code style!**
- `git diff --check`: sin errores.
- Migración de índices probada en base local (up/down) con creación de índices únicos correcta.

## 10. Riesgos, límites y defectos preexistentes documentados

Defectos o límites que **no** se corrigieron silenciosamente en este refactor:

1. **Reconstrucción de maestros vs actualización en vivo**: `rebuildAvailabilityAccountsMaster` filtra `financialConcept.affectsCashFlow = true`, mientras las actualizaciones en vivo históricas no filtraban esa bandera; `rebuildCostCentersMaster` filtra tipos `OUTGO/PURCHASE`, mientras las actualizaciones en vivo no filtran por tipo. La agrupación e identificación por moneda del rebuild de centro de costo ya quedó corregida (`month-year-costCenterId-symbol`) y no se asume `R$` cuando falta el símbolo; las diferencias de filtros siguen siendo comportamiento preexistente a decidir en ticket separado. Los rebuilds son transaccionales y conviven con escrituras concurrentes mediante el reintento nativo de `withTransaction`, además de exigir mes cerrado en los endpoints.
2. **Validación de contribución online**: `RegisterContributionsOnline` valida el mes con el año de la fecha de ejecución (`date.getFullYear()`) y el mes de `paidAt`. Se preservó tal cual.
3. **Cancelación de registros `PENDING`**: `CancelFinancialRecord` históricamente aplica efectos inversos aunque el registro original estuviera `PENDING` (que nunca afectó saldo). Se preservó el comportamiento para no cambiar reglas contables sin definición funcional.
4. **Fecha de cancelación manual vs mes original**: la cancelación manual valida el mes del registro original, mientras el registro `REVERSAL` y sus efectos se contabilizan en la fecha de cancelación. Se determinó explícitamente el periodo de efectos con la fecha de cancelación (evitando la fecha del worker); la discrepancia con la validación manual original queda documentada.
5. **Cascadas de compras fuera de la transacción**: el pago de cuenta por pagar actualiza la proyección de la compra vía `PurchasesEvent`, y la cancelación de un registro de compra elimina la compra vía el mismo evento. Son publicaciones Redis/BullMQ posteriores al commit y no participan de la atomicidad financiera. No se movieron dentro de la transacción porque son una frontera de contexto y el borrado de archivos/notificaciones no transacciona con MongoDB.
6. **Creación de préstamo (cuenta por cobrar)**: el flujo de `AccountReceivable.controller` crea la cuenta por cobrar y luego el registro financiero de desembolso en dos pasos; la liquidación de cuotas sí quedó transaccional. Se documenta como límite pendiente.
7. **Dirección de cancelación de transferencias**: `ApplyFinancialRecordEffects.applyCancellation` determina la dirección por el tipo del registro (`INCOME` → `MONEY_OUT`, resto → `MONEY_IN`) en lugar del tipo del concepto. Esto corrige el caso de la pata destino de una transferencia interna cuyo concepto es `OUTGO` pero cuyo registro es `INCOME`; sin esto la reversión de transferencias no restauraba la cuenta destino.
8. **Transacciones MongoDB**: requieren replica set/sharded cluster. Los tests de concurrencia/rollback se ejecutaron contra un replica set local; entornos standalone no soportan estas garantías.
