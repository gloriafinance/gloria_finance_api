# MCP DEV06.5/06.6: preparación y confirmación de ingresos recibidos

Este candidato es **opt-in**, sin nuevas rutas públicas ni cambios de bootstrap.
`createGloriaMcpReadCatalog` conserva sus seis consultas. Para habilitar este
candidato en el boundary interno se configura explícitamente
`incomeConfirmationPage` HTTPS (mismo origen, path sin colisión); el boundary
compone las tres tools de preparación con esa URL y exige el scope correspondiente. Sin esa
opción no hay ruta de confirmación ni catálogo de ingreso. Se usa
`MCP_INCOME_OAUTH_SCOPES` (`mcp:income:prepare` y `offline_access` requerido
en la configuración técnica OAuth existente). El usuario puede no consentir
`offline_access`; no concede ninguna capacidad de negocio.
La autorización exige el scope consentido y el permiso ERP vigente
`financial_records:create`; ningún rol recibe acceso implícito. Una conexión
de lectura anterior no adquiere el nuevo scope. Consentimiento pt-BR/es/en
explica que preparar no contabiliza dinero. La flag única
`MCP_INCOME_ENABLED=true` anuncia los scopes separados `mcp:income:prepare`
`mcp:income:record` y `mcp:income:bank`; desactivarla retira los tres. Un grant existente conserva
sus permisos; el registro delegado requiere consentimiento explícito adicional.
El catálogo de preparación conserva el enlace first-party para clientes que
no tienen el scope de registro para CASH. El permiso BANK es adicional y exige nuevo consentimiento explícito; no amplía grants existentes.

## Contratos

- `list_income_options({})` devuelve las cuentas CASH activas y los conceptos
  INCOME activos del tenant autenticado. Con `mcp:income:bank` incluye las cuentas BANK activas vinculadas a un banco propio activo **no integrado a proveedor**. Solo IDs de negocio
  (`availabilityAccountId`, `financialConceptId`), nombres, tipo y símbolo de la cuenta.
  No expone IDs Mongo, saldos, datos bancarios, descripciones de catálogos ni PII.
  Los nombres no son necesariamente únicos: nunca resolver por nombre ni
  escoger entre nombres ambiguos. Pedir al usuario que identifique la opción.
  Cada catálogo tiene límite completo 1000, consultado con 1000 + 1; si excede o
  el resultado MCP supera 64 KiB, error sin lista parcial.
- `prepare_income({availabilityAccountId, financialConceptId, symbol, amount,
date, description?})`: IDs exactos del catálogo, símbolo declarado por el
  usuario igual al símbolo de la cuenta (fuente autoritativa), monto JSON number
  finito positivo como en registro manual, sin nueva escala, conversión ni
  redondeo, fecha calendario UTC YYYY-MM-DD real no futura, descripción opcional
  string según contrato manual. Se consulta el catálogo vigente por tenant, ID,
  tipo y activo con Criteria `one`; no se aceptan tenant, actor, source,
  status, referencias ni cuentas/conceptos de otros tipos. Se verifica el mes
  contable para no preparar una operación que ya sería inválida. Es una
  comprobación de UX anterior a la confirmación; el caso de uso
  `CreateFinancialRecord` conserva su validación transaccional del mes.
- Devuelve operationId opaco, estado PENDING, confirmationRequired:true,
  confirmationUrl first-party exacta solo para CASH, tipo de cuenta, vencimiento, importe/fecha/símbolo y
  etiquetas de cuenta/concepto. La descripción se persiste exactamente y se
  incluye cuando el catálogo permite registro delegado y existe descripción.
  La página de confirmación muestra el detalle completo, escapado. No entrega financialRecordId antes de confirmar.
- `get_income_operation_status({operationId})`: ID v4, consulta exacta por
  operación y binding user/church/client/grant. Otro usuario, tenant, cliente
  o generación no obtiene su estado. PENDING es borrador; EXPIRED se deriva
  del vencimiento. Nunca inventa recibo ni estado de contabilización. El
  estado CONFIRMED incluye recibo, CANCELLED/EXPIRED/PENDING no.

- `confirm_income({operationId,file?})`: registra ingresos CASH o BANK manual ya recibidos
  desde el borrador inmutable de esa conexión exacta, con grant vigente,
  scope `mcp:income:record` y RBAC fresco. Reutiliza la confirmación y
  transacción existentes; no efectúa cobros, pagos ni transferencias.
  Repetir la misma operación confirmada devuelve el recibo, sin repetir el
  registro. La autorización delegada OAuth no es evidencia verificable por
  Gloria Finance de una aprobación personal por operación. El usuario puede
  elegir solo preparación y confirmar CASH mediante la página first-party. BANK sin soporte de transferencia de archivos debe usar el registro manual existente, no el formulario MCP.

## Persistencia y garantías

El draft pertenece a la colección ERP separada `mcp_income_operations`.
El caso de uso genera una UUID v4 y un URN de registro financiero asociado.
Almacena selección inmutable, referencia exacta del grant, user/church/client
verificados por la autorización, fecha de creación y vencimiento de **15 min**. Solo BANK guarda `bankId` como enlace inmutable; en CASH no existe ese dato, incluso en los borradores anteriores. Sin nuevo estado ni migración de ERP.
No recibe esos datos desde argumentos del cliente. El repo usa `one`
heredado; Criteria 2.3.0 no ofrece insert-only, por eso se usa `insertOne`
en el comando de creación, con índices únicos operationId/financialRecordId:
una colisión falla y no sobrescribe el draft. La composición de seguridad
verifica el mismo cliente ERP/majority antes de inicializar índices opt-in;
no hay TTL que elimine futuros recibos. El vencimiento es lógico.

PREPARE solo crea el draft aislado y STATUS/CATALOG son consultas. Si se pierde
la respuesta o se aborta después de iniciar la preparación, el borrador puede
existir hasta vencimiento; repetir PREPARE crea otro borrador, **no** otro
ingreso. No se garantiza idempotencia de preparación.

## Confirmación first-party (DEV06.6)

- GET de la página explícita con único query operationId v4. Sin sesión
  muestra login standalone, sin revelar el borrador. Reutiliza cookie SDK,
  mismo origen/HTTPS, no-store, CSP, escape HTML, read-only preview y actor/iglesia
  actuales. El resumen pt/es/en muestra cuenta, concepto, símbolo, importe
  sin redondeo, fecha UTC, descripción y expiración; ninguna navegación se
  toma de argumentos del cliente. La UI informa que una preparación aún
  no modifica saldos y la confirmación revalida el acceso.
- Solo CASH puede confirmarse mediante POST first-party; BANK se rechaza antes de contabilizar y la página no ofrece confirmación. Para CASH, POST exactos `/confirm` y `/cancel` bajo la página, JSON estricto
  `{operationId,confirm:true}` y `{operationId,cancel:true}`, Origin UI
  exacto antes de leer body, límites/rate actuales. La sesión first-party no exige un token OAuth del host. El usuario debe estar autenticado en Gloria Finance.
- Para PENDING la admisión de confirmación exige el grant exacto todavía
  activo, scope consentido, permiso vigente y tenant/user actuales; usa
  la misma autoridad fresh de MCP, pero no fabrica ni requiere un token OAuth
  en el navegador. El actor se obtiene del usuario ERP vigente. Si la
  revocación o pérdida de RBAC se observa antes de admisión, no confirma.
  Después de admisión válida, un disconnect/cambio de permiso no cancela
  retroactivamente una decisión humana ya admitida. No se promete
  serialización entre documentos de autorización y ledger.
- CAS exacto de la operación PENDING más vencimiento vigente establece
  estado CONFIRMED y recibo con el financialRecordId estable **dentro de
  la misma transacción** que `CreateFinancialRecord.execute(...,tx)`:
  ingreso manual CLEARED, cuenta/concepto activos y tipo exacto, moneda
  y etiquetas iguales al resumen; si cambiaron se requiere nueva preparación.
  El core comprueba el mes dentro de la transacción y aplica saldo/maestro.
  No se crean pagos, movimientos bancarios u otros efectos. Si falla el
  core, también se revierte el CAS/recibo. La lectura de concepto/mes
  no serializa cambios posteriores de esos documentos; se conserva la
  semántica de comprobación observada del ERP, sin locks globales.
- Cancelación de PENDING propio CAS con expiración, nunca anula un ingreso
  confirmado. Cancelación y recibo terminal propios siguen disponibles
  con sesión activa del mismo usuario/iglesia después de disconnect;
  no permiten nueva escritura financiera. Un replay terminal devuelve
  el estado/recibo exacto. Dos confirmaciones no crean dos registros.
- Si se desconoce el resultado de la transacción, solo se devuelve éxito
  al observar el recibo persistido exacto con la política ERP majority;
  si no se puede verificar, se devuelve outcome_unknown y la UI indica
  recargar/consultar el mismo operationId. No se genera otro recordId,
  no se declara fracaso ni se promete cancelación de operaciones en curso.
  No se ha probado failover real; la respuesta perdida se prueba con
  transacción Mongo real y fallo de observación controlado.
- Esta ruta y herramientas son solo composición opt-in de candidato
  no productivo; no se habilitan en bootstrap ni se despliega.

## Cambio puntual de contrato de catálogo

`SearchAvailabilityAccountByChurchId` confía en el churchId de sus callers
autenticados y el filtro tipado `many({churchId,active:true})`. Se retiran
validaciones duplicadas de esos campos y fixtures incompatibles
con el contrato (arrays BSON en campos string/boolean o invocaciones
Reflect con tipos inválidos). Se conservan aislamiento real de tenants,
cuentas inactivas, moneda, saldo, timestamp canónico y límite completo.

## Comprobantes e ingresos bancarios manuales (DEV11.9/11.10)

- Se reutiliza el descargador restringido de #236, `openai/fileParams: ["file"]`,
  StorageProviderService y el `voucher` de `CreateFinancialRecord`. Se guardan
  los bytes exactos que el host entrega, sin persistir ni devolver URL, query,
  file ID o ruta de Storage; el host puede haber convertido el formato.
- La selección BANK queda vinculada al `bankId` persistido, no a una
  inferencia del nombre del comprobante. La cuenta vigente debe seguir
  activa, propia, con el mismo símbolo, nombre y banco manual activo. El
  archivo se exige antes de la primera confirmación BANK; sin archivo o
  descarga fallida no se registra. El grant se revalida tras la carga.
- La transacción existente incluye claim y recibo de operación, voucher y
  registro INCOME MANUAL CLEARED, saldo, maestro y movimiento bancario sin
  duplicar contabilidad. El banco no se considera conciliado por un archivo.
  No se llama a Asaas ni se crea una contribución individual de miembro.
  Una recepción de proveedor integrado ya contabilizada por webhook no debe
  registrarse de nuevo. Si el receptor o la existencia de un registro previo
  no es inequívoca, resolverlo con el usuario antes de preparar. La aplicación
  no deduce identidad de pago de una imagen ni garantiza deduplicación entre
  canales o borradores diferentes; el replay por operationId es idempotente.
- `voucherAttached` indica la presencia del voucher cuando se verifica en el
  registro. Una operación terminal devuelve su recibo sin redescargar ni
  sustituir el archivo. La lectura exacta del registro permite borrar una
  carga perdedora; ante commit incierto se conserva el archivo para evitar
  borrar un comprobante válido. Puede quedar un archivo huérfano ante un
  fallo de proceso entre la carga y la transacción (misma limitación de #236).
- Los permisos `mcp:income:prepare` y `mcp:income:record` siguen restringidos
  a CASH sin consentimiento adicional de `mcp:income:bank` (misma flag única).
