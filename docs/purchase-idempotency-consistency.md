# Idempotencia y consistencia del registro de compras

## Flujo anterior

`RecordPurchase` resolvía la cuenta y el centro de costo, `BasePurchaseRecord`
creaba y guardaba `Purchase`, y luego `DispatchCreateFinancialRecord` publicaba
`CreateFinancialRecordJob`. El job guardaba `FinanceRecord` y publicaba en
paralelo los jobs de saldo de cuenta, maestro de cuenta y maestro de centro de
costo. `QueueDispatcher` ejecutaba `queue.add` dentro de un contexto asíncrono,
pero el contrato no permitía confirmar el despacho ni recuperar explícitamente
un trabajo fallido.

Los repositorios de compra y maestros usaban el `_id` de Mongo como identidad de
upsert. Reintentar con una nueva instancia del agregado podía crear otro
documento. Los jobs de saldo y centro de costo hacían leer-modificar-escribir,
por lo que dos workers concurrentes podían aplicar el mismo movimiento dos
veces.

El patrón de pagos recurrentes ya usa un digest SHA-256 durable para el registro
financiero y un `jobId` determinista, además de un índice único por recurrencia y
competencia. Ese patrón evita duplicados de la misma competencia, pero no
resuelve compras porque la compra no tenía una identidad equivalente y sus
efectos secundarios no tenían una clave de movimiento.

## Solución

Las operaciones originadas por Gloria Assistance usan una identidad derivada de
`churchId`, `sessionId` y el tipo literal `PURCHASE`. El digest se guarda como
`operationId` en la compra y en el registro financiero; también se conservan el
tipo, el `sessionId` y una huella de los datos financieros inmutables. La huella
permite rechazar una reutilización de la identidad con importe, fecha, cuenta,
concepto, centro o productos incompatibles.

La compra y el registro financiero usan `$setOnInsert` con índices únicos. Una
repetición devuelve el documento ganador, conserva su `purchaseId` y vuelve a
publicar el trabajo financiero con el mismo `financialRecordId` y un `jobId`
compatible con BullMQ.

Cada efecto derivado del registro financiero recibe ese mismo
`financialRecordId`:

- saldo de disponibilidad: `$inc` y `$addToSet` se ejecutan en una sola
  actualización atómica condicionada a que el movimiento no esté aplicado;
- maestro de cuenta: usa la misma condición atómica y un periodo derivado de la
  fecha contable del registro;
- maestro de centro de costo: usa una clave de maestro estable por centro,
  periodo y moneda, además del mismo marcador de movimiento;
- movimiento bancario: cuando existe, usa `financialRecordId` como identidad
  única durable en MongoDB.

Las escrituras tradicionales y las de Assistance comparten los mismos métodos
atómicos de movimiento. Las tradicionales omiten el marcador y aplican sólo
`$inc`; las de Assistance condicionan la actualización por el marcador y usan
`$addToSet` en la misma operación. Así se evita que un read-modify-write
tradicional sobrescriba un incremento concurrente.

Los trabajos secundarios también reciben `jobId` deterministas derivados del
registro financiero y del destino (`availability-balance`, `cost-center-master`
o `bank-movement`). Así, una ejecución repetida puede reintentar un secundario
fallido, publicar uno que falta o dejar sin cambios uno ya completado.

Si falla un job posterior al registro financiero, el reintento vuelve a publicar
los trabajos con las mismas claves. Los trabajos ya aplicados quedan protegidos
por sus marcadores atómicos; los trabajos faltantes se ejecutan. El voucher no
se elimina cuando el registro financiero ya fue persistido.

La ruta HTTP de compras identifica primero una recuperación autorizada mediante
`financialRecordId`, `operationId` y `operationFingerprint`. Sólo en ese caso
omite la validación del período de la compra original; una compra nueva, o una
huella incompatible, continúa pasando por `FinancialMonthValidator`. Si el
registro persistido está en `VOID`, la solicitud se reconoce sin recrear la
compra y el comprobante recién cargado se elimina.

Si el job financiero determinista ya existe en estado `failed`, el dispatcher
lo recupera con `retry("failed")` en lugar de intentar crear un duplicado que
BullMQ ignoraría. Si el job principal está `completed` pero pudo faltar un
secundario, la opción de recuperación lo vuelve a encolar; los `jobId` de los
secundarios evitan repetir los efectos ya aplicados. Los jobs fallidos se
conservan para permitir esa recuperación.

Se conserva `QueueDispatcher.dispatch` para los consumidores existentes que
trabajan en modo fire-and-forget. Ese método captura y registra los errores para
evitar rechazos no manejados. Sólo el flujo de compras de Assistance usa
`dispatchConfirmed`, que se resuelve después del `queue.add` o de recuperar un
job fallido y propaga los errores al flujo llamador. Los productores existentes
de cuentas por pagar, cuentas por cobrar, contribuciones, recurrentes,
cancelaciones y transferencias conservan sus despachos y jobs originales.

## Persistencia e índices

Se añadieron índices únicos parciales para las identidades nuevas en `purchases`,
`financial_records` y `movement_bank`, y claves únicas para los documentos
maestros. Los arrays `appliedFinancialRecordIds` son compatibles con documentos
anteriores porque un campo ausente satisface la condición `$ne` de la primera
aplicación de una operación nueva. No se ejecutó ningún backfill ni modificación
de datos existentes. Un documento histórico sin marcador no se interpreta
automáticamente como un efecto pendiente: la recuperación idempotente se aplica
únicamente a operaciones de compra que llevan una identidad financiera nueva y
explícita.
Los campos iniciales que también se actualizan con `$inc` o `$addToSet` no se
incluyen en `$setOnInsert`, evitando operadores MongoDB solapados.

La migración
`20261215090000-add-purchase-idempotency-indexes.js` crea los índices de forma
idempotente. Antes de crear las claves únicas de maestros detecta duplicados y
falla explícitamente; no elimina ni combina datos históricos. Debe ejecutarse en
el ambiente correspondiente antes de habilitar el flujo que dependa de esos
índices.

Los rebuilds leen los registros realizados del período, reconstruyen los
marcadores disponibles en esa fuente y escriben el reemplazo dentro de una
transacción Mongo existente. El rebuild de centros de costo agrupa por centro y
símbolo para conservar la separación monetaria original.

## Transacciones y limitaciones reales

La versión instalada de `@abejarano/ts-mongodb-criteria` expone
`MongoTransaction.run` y ya existe `DatabaseTransaction`, por lo que el driver
puede usar transacciones cuando Mongo se ejecuta con un replica set o Atlas. El
URI de desarrollo no permite afirmar que todos los ambientes locales tengan esa
capacidad. Además, una transacción Mongo no puede incluir de forma segura el
`queue.add`; por eso no simplifica el fallo entre persistencia y publicación.

La garantía implementada es atómica por efecto y durable en MongoDB, no una
transacción distribuida entre Mongo y Redis. Si Mongo deja de estar disponible
después de confirmar una publicación, BullMQ conserva el trabajo; si el enqueue
falla, el error es visible y la operación puede repetirse con la misma identidad
cuando el consumidor de Assistance la reintente.

La ruta del voucher no forma parte de la huella de idempotencia: el almacenamiento
puede generar una ruta UUID distinta al reintentar el mismo multipart. La huella
usa los datos financieros y de negocio estables, mientras que el registro
persistido conserva el voucher de la primera operación.

El `bankId` no se copia al registro financiero porque la cuenta de disponibilidad
no permite cambiar su fuente: el caso de uso de actualización sólo acepta nombre
y estado activo, y las cuentas con movimientos no pueden eliminarse. Por la
misma razón la recuperación usa la cuenta actual por su identidad estable. Las
cancelaciones mantienen el flujo de `main`; sus efectos usan la fecha de reversión
y no se añadió idempotencia global para cancelaciones.

Las compras manuales sin `sessionId` mantienen su identidad aleatoria y su
comportamiento histórico. La idempotencia durable por operación está preparada
para el contrato de Gloria Assistance; el registro automático desde Telegram
continúa fuera del alcance de este cambio.

## Impacto y validación

No se cambia el significado contable ni los importes. Los pagos recurrentes
siguen usando su digest, su índice y su `jobId` existentes. Los registros
financieros antiguos no se eliminan ni se reescriben. Los rebuilds existentes
conservan los marcadores de los registros efectivamente incluidos en el período
reconstruido y mantienen separados los centros de costo por moneda; esto no
constituye un backfill masivo de documentos históricos fuera del período
solicitado. Se agregaron pruebas para
reintentos concurrentes, identidades distintas, aislamiento por iglesia,
conflictos de huella, fallos después de persistir y reejecución de efectos.

La referencia funcional de la entrega es la tarea Todoist `6j9MxJ4jrFp69qHp`.
