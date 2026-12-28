# MCP-DEV-04.2 · Lecturas financieras

Se incorporan tres registros internos en `FinancialReadTools.ts`. No se
modifica bootstrap, no se habilita ningún endpoint ni se ejecutan migraciones
o cambios de configuración de producción. Se conservan las políticas
`MCP_READ_TOOL_POLICIES` de [DEV-04.1](mcp-read-catalog.md): scope consentido
y RBAC exacto vigente (incluido OR de cuentas). El callback conserva
reintrospección/fresh RBAC, cliente ERP verificado antes y después y señal
de abort. Cada input y output es Zod estricto; el caso de uso recibe solo
la iglesia de McpIdentity. Todos son read-only explícitos
(`readOnlyHint: true`, `destructiveHint: false`) y sus textos JSON son datos,
no instrucciones.

## Contratos

### get_account_balances

Scope `mcp:balances:read`; permiso
`financial_configuration:availability_accounts` OR
`financial_configuration:read_availability_accounts`. Input {} estricto.

Reutiliza `SearchAvailabilityAccountByChurchId`, incluido límite completo
de 1000 activas (lee 1001 y rechaza si excede, no trunca). Devuelve
`accounts: [{name,type,symbol,balance,lastUpdate}]` y
`totalsByCurrency: [{symbol,balance}]`. Cada total usa **todo** el catálogo
autorizado, suma exclusivamente el mismo símbolo exacto con números finitos
como el ERP, sin conversión, redondeo adicional, reconstrucción por movimientos
ni imputación de moneda. La aritmética usa JS number como el ERP; no se le
atribuye precisión decimal distinta de la fuente. Un overflow o valor
inválido rechaza todo el resultado. Es saldo acumulado actual, NO neto
del período. `lastUpdate` es fecha UTC del último movimiento aplicado
(o null registrado), no necesariamente la fecha mayor. Sin cuentas activas,
ambos arrays vacíos. El timestamp sigue sujeto al gate de migración/rollout
de [DEV-03.4](mcp-readiness-account-balances.md).

Sin IDs, `source`, banco, provider, PII o metadatos de cuenta.

### get_financial_summary

Scope `mcp:summary:read`, permiso `reports:income_statements`. Input
`{year,month}` requerido, enteros 1000–9999 y 1–12, sin coerción o anual
implícito. Reutiliza `IncomeStatement` y proyecta sus agregados, no recalcula
ni reconcilia los dos orígenes:

- `year, month, resultByCurrency: [{symbol,totalIncome,totalExpenses,netIncome}]`:
  criterio contable del informe por **ejecución UTC**, CLEARED/RECONCILED,
  con flags afecta resultado/balance existentes.
- `accountPeriodNetByCurrency: [{symbol,income,expenses,net}]`:
  maestro de disponibilidad por **competencia contable**, neto del período
  (campo fuente `total`). NO saldo actual/acumulado. Las dos secciones
  pueden diferir legítimamente.

Sin raw masters, centros, cuentas, nombres, IDs, PII, totales globales o
moneda inventada. Se conservan arrays vacíos si no hay datos. La incertidumbre
de símbolo imputado históricamente por migración antigua (ver [DEV-03.2](mcp-readiness-income-statement.md))
es un gate de auditoría de procedencia, no se reconstruye en el tool.

### list_financial_records

Scope `mcp:records:read`, permiso `financial_records:read`. Input
`{startDate,endDate,page,perPage}` requerido: días calendario reales
YYYY-MM-DD UTC inclusivos (00:00:00.000 hasta 23:59:59.999), rango ordenado
máximo 366 días, page 1–1000 y perPage 1–50 enteros, sin coerción. No
selector de iglesia, cuenta, concepto, persona, estado ni IDs.

Reutiliza `FetchingFinanceRecord` y su Criteria existente; salida
`{page,perPage,count,nextPag,rows:[{date,amount,symbol,type,status,financialConceptName}]}`.
Date ISO UTC con milisegundos, importe finito, símbolo exacto del snapshot
de cuenta (no de configuración actual), enums existentes. Se comprueba
tenant exacto de cada agregado hidratado, fecha válida dentro del rango y
que la página respeta el límite. Concepto presente tiene nombre no vacío
sin normalización; si el snapshot declara churchId, debe ser exacto.
Ausencia de churchId histórico no se sustituye con otro ID; null para nombre
solo en REVERSAL sin concepto, no para un concepto corrupto. Sin nombres
de cuenta, IDs, voucher, descripción, referencia, actor o PII; no sumar.
PENDING y VOID se mantienen en el listado, no indican realización. Orden
date DESC, sin garantía de desempate entre fechas iguales ni snapshot
across pages. El conteo y nextPag provienen de la fuente estándar; si
nextPag supera 1000, consultar rango menor en vez de inferir fin o inventar
página. Las lecturas de count y página no son una transacción snapshot. Count es
exacto al tenant escalar y filtro fuente, no una auditoría de campos no
leídos de otras páginas: una fila malformada de ese tenant puede contar
aunque esté fuera de la página. Si una fila inválida llega a la página
solicitada, falla la respuesta íntegra; no se agrega scan de validación
global ni se ocultan filas.

## Corrección de aislamiento en la fuente (evidencia real)

Criteria 2.3.0 traduce EQUAL a {$eq: value}; Mongo puede coincidir con arrays
como `churchId: [A,B]` y tanto find como countDocuments incluyen esa fila.
Prueba local Mongo 7.0.26, base 3380c4e0: un registro A, uno B y uno con
array [A,B] anterior fuera de primera página (perPage1). Caso de uso y
repositorio real devolvían para A count2/next2/ids[A], para B
count2/next2/ids[B]. Con este cambio ambos count1/next null/ids propios.
Validar solamente fila hidratada no protege el count de página. No se
requiere ni se añade una consulta extra.

La API pública Criteria no expresa igualdad escalar ($expr/$type), y
`MongoRepository` 2.3.0 declara private criteriaConverter/searchByCriteria/
paginate/hydrate. Se override **únicamente** el método estándar `list` en
FinanceRecordMongoRepository, sin nuevo findByX ni paths alternativos.
Se usa el `MongoCriteriaConverter` exportado, filtro indexed EQUAL y
`$expr` exacto scalar churchId con literal server-owned al **mismo** filtro
de find y count; sort/skip/limit, asignación de id de AggregateRoot, nextPag
y count existentes. Ambos usan mismo sessionFor(options.transaction).
Los tres únicos consumidores existentes son FetchingFinanceRecord,
GenerateFinanceRecordReport (perPage1000, mismos filtros y export) y
ReverseInternalTransfer (EQUAL churchId, filtros reference y transaction).
Ninguno usa joins/relations, `FinanceRecord.relations()={}`; la firma
MongoReadOptions se conserva pero se rechazan explícitamente joins/relations
no vacíos, y Criteria sin tenant EQUAL literal exacto. No se ignoran opciones.
Prueba de export CSV con stub de escritura y repositorio real; no enviar
email ni crear archivos reales. Regresión transaccional de reverse transfer.

IncomeStatement mantiene many(periodFilter) con filtro indexable de maestros;
antes de agrupar exige churchId/year/month escalares exactos de los
primitives hidratados (en anual, month entero 1–12). Si hay maestro ambiguo
se falla cerrado antes de devolver totales. Se exige churchId exacto
también del agregado iglesia encontrado. La agregación existente
fetchStatementCategories añade $expr de pertenencia escalar exacta, status
realizado escalar, date Date y flags booleanos exactos; preserva match
indexable, hint, cálculos, validación previa de amount y símbolos. No
incluye datos de un tenant ambiguo, ni cambia los registros legítimos o
añade consultas. Otras formas de corrupción histórica no se reparan.
Los logs de búsqueda de saldos/resumen eliminan tenant literal.

## Límite de resultado

`mcpReadResult` comparte entre estas tools y contexto una validación del
DTO estricto y medición UTF-8 del **JSON CallToolResult completo**
(incluye structuredContent y su texto JSON duplicado). Máximo 64 KiB
por resultado de éxito, sin medir documentos raw o solo una copia.
Si supera, retorna error explícito y no structuredContent, lista parcial
o total parcial; no recorta filas ni importes. El SDK valida asimismo
su outputSchema oficial. El límite no reemplaza deadline de frontera ni
pretende acotar todos los bytes leídos de MongoDB. El límite de fuente
de cuentas, las páginas/rango de registros y el mes del resumen se mantienen.

## Pruebas

Pruebas locales sintéticas Mongo replica set, ambos SDK reales
2025-11-25 y 2026-07-28, OAuth real PKCE, dos tenants y dos símbolos,
proyección conciliada con fuente, RBAC OR revocado y scopes, errores
de argumentos, importes/símbolos/fechas/periodos corruptos, reversión,
paginación y count exacto, error de límite sin resultado parcial.
Regresión de export, reverse-transfer/finanzas y reportes; unidad de
tamaño exacto incluyendo UTF-8/escapes. No usar credenciales o datos
productivos ni ejecutar migraciones de producción.
