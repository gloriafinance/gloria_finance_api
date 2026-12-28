# MCP DEV06.5: preparación de ingresos recibidos en efectivo

Este candidato es **opt-in**, sin nuevas rutas públicas ni cambios de bootstrap.
`createGloriaMcpReadCatalog` conserva sus seis consultas. Se puede componer
`createGloriaMcpIncomeCatalog` por separado, con
`MCP_INCOME_OAUTH_SCOPES` (`mcp:income:prepare` y `offline_access` requerido
en la configuración técnica OAuth existente). El usuario puede no consentir
`offline_access`; no concede ninguna capacidad de negocio.
La autorización exige el scope consentido y el permiso ERP vigente
`financial_records:create`; ningún rol recibe acceso implícito. Una conexión
de lectura anterior no adquiere el nuevo scope. Consentimiento pt-BR/es/en
explica que preparar no contabiliza dinero.

## Contratos

- `list_income_options({})` devuelve las cuentas CASH activas y los conceptos
  INCOME activos del tenant autenticado. Solo IDs de negocio
  (`availabilityAccountId`, `financialConceptId`), nombres y símbolo de la cuenta.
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
  comprobación de UX anterior a la futura confirmación; el caso de uso
  `CreateFinancialRecord` conservará su validación transaccional del mes.
- Devuelve operationId opaco, estado PENDING, confirmationRequired:true,
  vencimiento, importe/fecha/símbolo y etiquetas de cuenta/concepto.
  La descripción se persiste exactamente, sin repetirla en la respuesta MCP;
  la futura vista de confirmación first-party deberá presentar el detalle
  completo del borrador. No entrega URL de confirmación inexistente ni
  financialRecordId antes de confirmar.
- `get_income_operation_status({operationId})`: ID v4, consulta exacta por
  operación y binding user/church/client/grant. Otro usuario, tenant, cliente
  o generación no obtiene su estado. PENDING es borrador; EXPIRED se deriva
  del vencimiento. Nunca inventa recibo ni estado de contabilización. El
  contrato futuro CONFIRMED incluye recibo, CANCELLED/EXPIRED/PENDING no.
  En esta entrega no existen transiciones de confirmación/cancelación.

## Persistencia y garantías

El draft pertenece a la colección ERP separada `mcp_income_operations`.
El caso de uso genera una UUID v4 y un URN de registro financiero asociado.
Almacena selección inmutable, referencia exacta del grant, user/church/client
verificados por la autorización, fecha de creación y vencimiento de **15 min**.
No recibe esos datos desde argumentos del cliente. El repo usa `one`
heredado; Criteria 2.3.0 no ofrece insert-only, por eso se usa `insertOne`
en el comando de creación, con índices únicos operationId/financialRecordId:
una colisión falla y no sobrescribe el draft. La composición de seguridad
verifica el mismo cliente ERP/majority antes de inicializar índices opt-in;
no hay TTL que elimine futuros recibos. El vencimiento es lógico.

No hay escritura de registro, saldo, maestros ni banco. PREPARE solo crea el
draft aislado y STATUS/CATALOG son consultas. Si se pierde la respuesta o se
aborta después de iniciar la preparación, el borrador puede existir hasta
vencimiento; repetir PREPARE crea otro borrador, **no** otro ingreso. No se
garantiza idempotencia de preparación. La futura confirmación humana será
atómica/idempotente por operación y usará el mismo financialRecordId.
La confirmación, cancelación, recuperación de resultado incierto, UI
first-party y despliegue corresponden a tareas posteriores; no hay ruta
habilitada ni ejecución financiera en DEV06.5.

## Cambio puntual de contrato de catálogo

`SearchAvailabilityAccountByChurchId` confía en el churchId de sus callers
autenticados y el filtro tipado `many({churchId,active:true})`. Se retiran
validaciones duplicadas de esos campos y fixtures incompatibles
con el contrato (arrays BSON en campos string/boolean o invocaciones
Reflect con tipos inválidos). Se conservan aislamiento real de tenants,
cuentas inactivas, moneda, saldo, timestamp canónico y límite completo.
