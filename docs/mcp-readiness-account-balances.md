# MCP-DEV-03.4 · Saldos de cuentas y timestamp canónico

Sin herramientas MCP ni rutas nuevas. El caso existente SearchAvailabilityAccountByChurchId sigue siendo el origen de la lectura; no se recalculan saldos desde registros/maestros. `availability_accounts.balance` es acumulado actual de la cuenta y no el neto contable mensual del resumen. No sumar importes de símbolos diferentes ni convertir divisas.

## Evidencia del campo histórico

- [7e44d634](https://github.com/gloriafinance/gloria_finance_api/commit/7e44d634), primera implementación: el aggregate hidrata lastMove pero `toPrimitives` serializa lastUpdate. Los repositorios [a14c7dc5](https://github.com/gloriafinance/gloria_finance_api/commit/a14c7dc5), [f2a01bd9](https://github.com/gloriafinance/gloria_finance_api/commit/f2a01bd9) y [b6b73097](https://github.com/gloriafinance/gloria_finance_api/commit/b6b73097) hacían `$set: availabilityAccount` de la instancia con campo enumerable lastMove; por ello el formato legado puede existir realmente, aunque no se inspeccionaron datos productivos.
- Tras migrar a Criteria 2.x el upsert usa toPrimitives. Desde [#172, 7fadde90](https://github.com/gloriafinance/gloria_finance_api/commit/7fadde90), el comando adjustBalance ejecuta atómicamente `$inc: {balance: delta}` y `$set: {lastUpdate: params.lastMove}`; la fecha de ocurrencia procede de ApplyFinancialRecordEffects/UpdateAvailabilityAccountBalance. [Consistencia financiera](financial-transaction-consistency.md) documenta lastUpdate. Actualización administrativa no cambia saldo ni timestamp; los otros campos lastMove de maestros de centro de costo son entidades diferentes y no se tocan.
- No es el máximo cronológico de movimientos. El valor representa la **fecha del movimiento aplicado en la actualización del saldo**, no el reloj de commit ni necesariamente la fecha mayor de todos los registros (un registro atrasado puede hacer retroceder la fecha). Los escritores históricos usaban además fecha de ejecución. Por eso no se usa $max, no se intenta reconstruir cronología ni se infiere lastUpdate del createdAt o del saldo.

## Migración y rollout

`migrations/20261228140000-normalize-availability-account-last-update.js` opera exclusivamente en availability_accounts. Preflight verifica tipos BSON exactos y rango de Date representable en JS de **ambos** campos (Date/null/missing; arrays, strings, números y otros tipos inválidos abortan antes de modificar cualquier documento). Política explícita:

1. Si lastUpdate es Date válida, conservarlo **aunque** el legado lastMove sea distinto/mayor: autoridad del escritor actual, sin max.
2. Si lastUpdate es null/ausente y lastMove es Date válida, copiarla exactamente como timestamp histórico registrado. No es una prueba de que la cronología antigua esté completa.
3. Sin timestamp válido registrado en ambos, lastUpdate queda explícitamente null (desconocido/sin fecha registrada); no inventar una fecha.
4. Conservar lastMove tal como esté almacenado (Date, null o ausente), incluso cuando difiera de lastUpdate. Es evidencia histórica archivada, no un campo del contrato actual: no se lee, escribe ni expone como alias.

La actualización usa pipeline por documento sobre su estado actual, por lo que no pisa lastUpdate escrito por un movimiento confirmado entre preflight y update. No lee/copía snapshots de saldo, no modifica balance, symbol, source ni otros datos. Filtro por documentos pendientes y tipos válidos, majority/journal y verificación final por primary/majority. Segunda ejecución no cambia documentos. No debe migrarse con escritores antiguos de lastMove todavía activos; preflight comprueba estado inicial, no promete una transacción global ante un escritor incompatible durante el rollout. La comprobación final detecta documentos pendientes de migración/tipo inválido. La conservación del legado evita descartar diferencias históricas. No hay rollback automático de datos: un lastUpdate escrito después de migrar no se distingue de un valor copiado ni se sabe si originalmente faltaba o era null. down rechaza. El rollback de código consiste en desplegar juntos los artefactos anteriores compatibles de API y web, sin ejecutar down ni reescribir lastUpdate/lastMove; validar antes los escritores de esa versión y reconciliar cualquier incidencia. Un snapshot verificable y restaurable sigue siendo recomendable antes del despliegue; restaurarlo sin evaluar las escrituras posteriores puede causar pérdida de movimientos legítimos.

**Gate operacional:** verificar namespace ERP y disponibilidad de snapshot/backup restaurable (documentar si no existe), detener/retirar todos los escritores antiguos, ejecutar preflight/migración idempotente y comprobar postcondición antes del código nuevo, desplegar API y web coordinadamente (ver dependencia siguiente). No se ha conectado a producción ni ejecutado la migración allí.

La hidratación lee únicamente lastUpdate, sin fallback. Nueva cuenta inicializa lastUpdate=null hasta que se registra un movimiento, incluso con saldo inicial. El getter de lectura exige Date válida o null exactamente; la ausencia en documentos de cuenta tras migrar se rechaza. No se migran snapshots embebidos en otros dominios (p. ej. contribuciones/registros antiguos), su hidratación sigue sin inventar timestamps; la validación pertenece a la lectura del catálogo.

## Lectura completa, scope y clientes

El repositorio conserva `many({churchId,active:true},{limit:1001})`; se valida también tenant/active exactos de documentos hidratados (Mongo igualdad puede coincidir con arrays), nombre no vacío, tipo AccountType, balance número finito, symbol exacto según requireFinancialCurrencySymbol, Date válida/null. No hay coerciones, no se toma moneda de la iglesia, ni se presenta un balance inválido como cero. Límite server-owned: hasta 1000 cuentas activas, si se obtiene la adicional se falla explícitamente sin truncar el catálogo. REST conserva array y sus campos usados por configuración y selección (incluyendo source y sus IDs); la futura proyección MCP será distinta. Límite no es paginación ni total parcial.

Se incorpora el índice no único `{churchId:1,active:1,_id:-1}` (sort por defecto de many 2.3.0), sin retirar índices existentes. Explain MongoDB 7.0.26 sobre 1200 documentos sintéticos, filtro/sort/limit exactos: índice _id previo examinaba 1200 para 80 resultados; nuevo IXSCAN por churchId/active examina 80, devuelve 80 y conserva el sort, sin sort adicional. No es benchmark de producción.

GET /api/v1/finance/configuration/availability-account/:churchId conserva selector requerido; ahora exige que coincida exactamente con req.auth.churchId, usa exclusivamente tenant autenticado, 403 previo a acceso si falta/difiere. Solo se corrige esa ruta. Su Can literal acepta OR `financial_configuration:availability_accounts` y `financial_configuration:read_availability_accounts`: ADMIN/TREASURER tienen el primero, PASTOR el segundo, MEMBER ninguno en seeds. La policy futura DEV04 exigirá scope específico de saldos y ese OR server-owned de permisos exactos, sin implicación genérica, wildcard ni bypass; no modificar roles ni registry ahora.

### Dependencia web

La ruta REST envía el aggregate y Bun Platform Kit 1.3.0 usa JSON.stringify, por eso el campo privado anterior lastMove se exponía en el JSON cuando se hidrataba, aunque el escritor de primitives ya usaba lastUpdate. Al renombrarlo se obtiene **un solo campo JSON lastUpdate: string|null** canónico, sin alias ni duplicación. [Frontend main ec10ec1](https://github.com/gloriafinance/gloria_finance_front/blob/ec10ec1e81d15391b2227106cc2e09bff0976e3a/src/services/dashboardApiService.ts#L176-L202) tipa lastMove?: string y [AccountsTab](https://github.com/gloriafinance/gloria_finance_front/blob/ec10ec1e81d15391b2227106cc2e09bff0976e3a/src/components/settings/AccountsTab.tsx#L343) consume esa fecha. **Antes de cerrar DEV03.4 y desplegar**, coordinar PR mínimo web para leer lastUpdate: string|null, manejar null sin inventar fecha; no mantener temporalmente ambos campos. Web y [Flutter main e50cc52](https://github.com/gloriafinance/gloria_finance_app/blob/e50cc52f4a3951f13596729c5480d84dc8cfa5fc/lib/features/member_experience/shared/service/availability_account_service.dart) llaman a la ruta por iglesia del contexto autenticado; Flutter no consume timestamp en su modelo, no necesita ajuste. Se conserva el resto del contrato REST existente. Este PR no modifica frontend/Flutter.

## Gate DEV-04

Reutilizar caso de uso validado y derivar tenant solo de McpIdentity. La respuesta MCP proyectará únicamente accountName, accountType, symbol, balance y lastUpdate (ISO UTC o null), sin availabilityAccountId, churchId, aggregateId, source, códigos bancarios, datos de proveedor, contacto ni campos de metadatos. No retornar primitives/aggregate crudos, no inventar sustitutos de moneda/fecha/importe, ni sumar divisas. Si la respuesta completa excede límites de frontera, rechazar en vez de devolver total parcial; sin registro de herramienta ni rutas públicas hasta completar la integración.

## Pruebas

```bash
bun test test/FinanceConfig
MONGO_TEST_URI='mongodb://127.0.0.1:27017/?replicaSet=rs0' bun test test/FinanceConfig/integration/AvailabilityAccountReadiness.integration.spec.ts
```

Replica set local desechable: migración real de variantes históricas, preflight inválido sin cambios, carrera determinista preflight/update mediante movimiento real, idempotencia. Lectura real de dos tenants/monedas, activa/inactiva, movimientos concurrentes y atrasados, límite completo 1000, dato inválido, comando filter/limit/majority, ruta REST auth y JSON canonical sin alias. Pruebas no usan ningún dato real.
