# DEV06.1 · Registro financiero manual REST

**Corrección de frontera del origen financiero.** Backport P1 aislado a partir de main
`f7a71ce54adbe991703dd87fe8bc955e9ab31f7a`, con cuatro archivos de código
idénticos a #206 (`45b699d4f8523689550589511fb658e22cc4127a`) y una sola
adaptación del controller: leer `account.toPrimitives().active` exacto,
porque el getter `isActive()` existe en integración #195, no en main.
No alterar el modelo ni sus timestamps. No incluye
la integración MCP, #195/#196, dependencias ni nuevas migraciones.
DRAFT retenido: no merge ni despliegue.

## Evidencia y alcance

En la base exacta de integración `1ea5425ffa35c11ec07feaae4635b9bfe2602ca3`,
equivalente para este flujo a main `f7a71ce54adbe991703dd87fe8bc955e9ab31f7a`,
el controller aceptaba accountId de otra iglesia: búsqueda por ID sin
tenant, luego el efecto de saldo/maestro usaba el tenant de esa cuenta.
Además propagaba body completo al job: el actor, identificador del
registro y referencia proporcionados por el cliente podían persistirse.
La reproducción exige token válido, permiso financial_records:create y
conocimiento de un ID ajeno; no se presupone explotación.

HTTP real local, JWT y RBAC reales, dos iglesias sintéticas, MongoDB
replica set 7.0.26, Bun 1.5.0 y Bun Platform Kit 1.3.0: actor A sin
permiso recibe 403; actor A con create y selección cuenta B recibe
201 en la base, balance A 100, B 100→125.25, un registro/maestro. La
inyección de createdBy, financialRecordId y reference en cuenta propia
también devuelve 201 y persiste los tres valores falsos. Ningún dato de
producción leído ni modificado. Con la corrección, selección ajena 400 y
mass assignment 422, sin balance/registro/maestro/movimiento/upload.

Cambios locales: el controller construye argumentos explícitos del job,
deriva tenant y nombre del actor de la autenticación, exige cuenta y
concepto propios, exactos y activos, centro requerido para OUTGO propio
activo, conserva las reglas de tipos de concepto y exclusión de
INVESTMENT existentes. El lookup existente de centro embebido rechaza
una raíz churchId ambigua antes de hidratar; postcheck del centro exige
owner exacto. No se agregan finders. Los callbacks BANK/recurring, métodos
de efectos comunes, estado CASH y reglas contables no se reescriben.
No se altera el alcance RBAC REST.

No se registra el body ni argumentos raw en validator/job; el job emite
evento fijo. Este PR no afirma haber completado una auditoría de otros
logs ni de otras rutas. Pertenencia común de BANK/recurring, status CASH
y orden transaccional respecto a cambios de catálogo/mes son gates
separados antes de MCP de escritura. La comprobación de catálogo actual
en la frontera no es garantía de serialización multidocumento.

## Contrato único

Ruta existente `POST /api/v1/finance/financial-record` (mismo
`financial_records:create`, autorización REST existente).

JSON `Content-Type: application/json`:

```json
{
  "amount": 25.125,
  "date": "2026-12-15",
  "financialConceptId": "<ID de concepto elegible>",
  "availabilityAccountId": "<ID de cuenta elegible>",
  "description": "Descripción opcional",
  "costCenterId": "<ID centro cuando corresponde>"
}
```

`amount` number positivo finito, sin coerción de string en JSON.
`date` fecha real `YYYY-MM-DD`, año no cero, convertido una vez a
medianoche UTC; invalida fecha inexistente o timestamp; período validado
por el caso común existente. IDs strings exactos no vacíos ni padding.
`description` string opcional; ausencia no se reemplaza por texto. Centro
es obligatorio para OUTGO; la ruta no agrega reglas contables nuevas a
otros tipos. Respuesta 201/mensaje existente sin alterar contabilidad.

Multipart `Content-Type: multipart/form-data; boundary=...`: mismos
campos de formulario, `amount` decimal literal string (sin signo,
exponente, coma ni padding), conversión una vez a number positivo
finito, comparación decimal round-trip estricta para rechazar pérdida
observable de precisión (p.ej. `9007199254740993` y
`0.10000000000000001`), sin límite nuevo de escala/techo ni redondeo.
`25.125` se conserva. JSON parser de BunKit ya entrega number; no se
afirma validar el lexema original ni exactitud decimal binaria global
del ERP. No se reimplementa parser HTTP. Opcional un solo archivo
`file` vía `req.files`, límites/MIME existentes del servidor; rechaza
archivo repetido/clave distinta, campos repetidos parseados como arrays
y extras en el objeto validado. Nunca URL/voucher directo en body.

**No se aceptan** churchId, createdBy, source, status, bankingOperation,
voucher, financialRecordId, reference, recurringPaymentId,
recurringCompetence, bankingExternalReference ni cualquier campo fuera
del contrato. El actor es `req.auth.name` y la iglesia
`req.auth.churchId`, no del cliente; source/status/tipo se asignan como
en la ruta histórica. El ID se crea en el dominio. No hay aliases,
doble contrato ni flags de transición.

422 por DTO inválido/archivos ambiguos, 415 por media type no admitido,
400 por catálogo/mes inválido, 401/403 según autenticación/RBAC vigente.
No se sube archivo antes de validar transporte, autorización y catálogo;
si hay archivo, se consulta FinancialMonthValidator antes de storage
para un mes ya cerrado/ausente. Se mantiene la validación original
dentro de la transacción; una carrera de cierre posterior puede fallar,
en cuyo caso se conserva cleanup existente del upload de esa petición.
No afirmar resolución del commit incierto preexistente.

## Coordinación de consumidor y pruebas

Web main inspeccionado `ec10ec1e81d15391b2227106cc2e09bff0976e3a`:
`src/hooks/useFinancialRecordsApiQueries.ts:430-481` envía FormData con
churchId, o JSON con churchId/source/status/createdBy (email o fallback),
voucher y bankingOperation duplicado. `src/services/financialRecordsApiService.ts`
tipa ese DTO. DEV06.1-B debe retirar esos campos en ambos transportes y
eliminar contrato/actor cliente. Conservar file multipart y payload
manual estricto; no inventar voucher remoto. La aplicación Flutter main
inspeccionada `e50cc52f4a3951f13596729c5480d84dc8cfa5fc` es experiencia
member y no se identificó consumidor POST manual; no se acredita
comportamiento de versiones instaladas anteriores. Controlar release y
desencadenadores automáticos de main/PR frontend antes de activar.

Prueba HTTP real aislada: iniciar MongoDB 7.0.26 local, puerto 38160,
replica set `gloria-dev061` y esperar PRIMARY; no usar Mongo de producción.
```sh
# No usar URI ni claves reales. Replica set local descartable.
export MONGO_TEST_URI='mongodb://127.0.0.1:38160/gloria_synthetic?replicaSet=gloria-dev061&serverSelectionTimeoutMS=5000'
export CACHE_DRIVER=memory NODE_ENV=test BUCKET_FILES=synthetic-test-bucket
export MANUAL_RECORD_HTTP_TEST=1
bun test --config=test/fixtures/bunfig.manual-record-http.toml test/Financial/integration/manualFinancialRecord.integration.spec.ts
```

El bunfig de fixture no carga test/setup.ts, que mockea PermissionMiddleware
y Can. Su único mock preload suministra APP_DIR para evitar arrancar
bootstrap por imports de template de report/email; auth JWT, RBAC,
controller, middleware, adapter, persistencia y transacción reales.
Storage/queue son stubs locales; DB y servidor test se cierran y borran.
Para reproducir before, copiar únicamente este test y 2 archivos de
fixture al checkout exacto de base y filtrar
`-t 'denies create-permitted|rejects mass assignment'`; ambos casos
fallan por el 201 y persistencia arriba descritos. No ejecutar fixtures
contra un servicio externo.

## Gate de release P1 independiente (DEV06.1-C)

Consumidor web aprobado técnicamente, sin PR ni despliegue:
[compare](https://github.com/gloriafinance/gloria_finance_front/compare/main...feat/manual-financial-record-contract)
HEAD `0e094adf1a7c451428aba4f8ee4e1d1b226132c2` (árbol
`1c763d61b026fa41806f4092496e1d5c4ff5f162`). Contrato estricto único.
Web viejo/caché con API nueva recibe 422 al mandar extras; web nuevo
con API vieja deja sin actor la operación. No mezclar versiones.

**No ejecutar este plan sin autorización de release del responsable.**
- Confirmar los SHA exactos de API/web y que el diff de migraciones,
  dependencias y workflows permanece vacío. El workflow de PR API a main
  solo verifica; push a main ejecuta automáticamente instalación, migraciones
  (incluidas pendientes previas) y reinicio GCP. Verificar previamente el
  estado de migraciones pendientes y que #195 no entra; disponer de backup
  coherente probado/recuperable y plan de rollback. PR web a main puede
  publicar preview con configuración API productiva; no abrirlo anticipadamente.
- Aprobado un intervalo de mantenimiento, bloquear de forma efectiva la
  ruta POST manual antes de activar cualquiera de los dos commits y drenar
  operaciones en vuelo; no bloquear webhooks/otros ingresos legítimos por
  accidente. Verificar el mecanismo operativo existente, las instancias y
  los demás consumidores antes del corte. No asumir que un aviso UI detiene
  clientes antiguos.
- Desplegar versiones API y web correspondientes al mismo contrato mientras
  el POST manual está pausado. Verificar versiones/health y release de
  assets, recargar/invalidar tabs y cachés obsoletos. Asegurar que clientes
  de versión anterior no pueden hacer writes mientras se realiza el corte.
  Validación previa con fixtures aisladas y procedimiento de canario
  expresamente autorizado, no probar con iglesias reales sin permiso.
- Reabrir el POST solo al confirmar ambas versiones y controles. Monitorear
  errores de contrato 422/401/403 y disponibilidad sin loggear cuerpos,
  credenciales ni información financiera. Ante error mantener el write pause;
  si procede rollback, restaurar ambos artefactos compatibles juntos.
  Rollback de código no revierte registros ya comprometidos; una respuesta
  perdida es resultado incierto y requiere reconciliar el ledger antes de
  reintentar. No restaurar DB sobre operaciones legítimas posteriores sin
  autorización y plan específico de recuperación.

**Decisión pendiente del usuario:** mantenimiento con pausa verificable y
release coordinado, o requisito explícito de cero interrupción que obligue a
diseñar y aprobar una transición temporal con fecha de retiro. No se incluye
shim, alias ni compatibilidad oculta. No se ha accedido a infra/DB real ni
realizado ningún release.


## Reconciliation with published main

The P1 manual REST contract is already published in main. Integration
reconciliation uses main's controller, validator, auth middleware and
typed-fixture tests (including active concept lookup), while retaining
the separate DEV06.2 domain/transaction effects and MCP read foundation.
The historical release plan above describes the earlier isolated P1;
it does not authorize publication of the integration branch.
