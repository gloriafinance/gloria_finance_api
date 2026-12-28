# MCP-DEV-04.3 · Agenda pública y flujo de caja histórico

Completa las seis lecturas del catálogo de integración (ver
[mcp-read-catalog.md](mcp-read-catalog.md)). No monta rutas, registra clientes
productivos, cambia roles, ejecuta migraciones ni habilita herramientas de
escritura. Las dos nuevas funciones de registro reciben casos de uso
existentes por inyección manual, igual que las otras cuatro lecturas:

```ts
const agenda = createUpcomingEventsTool(
  new ListUpcomingScheduleEvents(ScheduleEventMongoRepository.getInstance())
)
const cashFlow = createCashFlowTool(
  new CashFlow(CashFlowMongoRepository.getInstance())
)
// Seleccionar explícitamente las herramientas al componer McpHttpBoundary.
```

## Contratos

- **list_upcoming_events**, scope `mcp:agenda:read` y permiso vigente exacto
  `schedule:read` **o** `schedule:configure`. No se infiere permiso por
  rol/superuser. Entrada estricta `to` ISO UTC canónico con tres dígitos de
  milisegundos y Z, page 1–1000, perPage 1–50, type opcional del enum real.
  No from/now, tenant, status, visibility, personas ni otros filtros del
  cliente. Captura el reloj del servidor una vez por llamada
  (la prueba aislada inyecta reloj fijo); `from <= to <= from + 90 días`
  transcurridos, inclusivo. El caso existente consulta PUBLIC/PUBLISHED
  superpuestos al intervalo: `endsAt >= from AND startsAt <= to`.
  Incluye eventos en curso y fronteras exactas. El resultado declara
  from/to, page/perPage, count/nextPag y solo eventos con title (máx. 150
  del dominio), type, startsAt/endsAt ISO UTC, timezone válido por Intl
  (no offset ni sustitución), location.name exacto. Sin IDs, equipos,
  participantes, actores, descripción ni otros campos. No inventa longitud
  máxima de ubicación o timezone que no esté en contrato de origen.
  Conserva startsAt ASC; no promete desempate estable/snapshot y cada
  página tiene un nuevo from de servidor. Si nextPag >1000, reducir horizonte.
- **get_cash_flow**, scope `mcp:cashflow:read` y permiso actual
  `financial_records:reports`. Entrada estricta `symbol` exacto no vacío
  ni espacios externos, startDate/endDate YYYY-MM-DD reales, orden y máximo
  366 días inclusivos, groupBy day/week/month obligatorio. endDate no puede
  superar el día UTC del servidor. Convierte los días a límites inclusivos
  UTC .000/.999, llama `CashFlow` una vez con tenant autenticado y
  `includeProjection: false`. Sin tenant, forecast, cuenta/centro/método,
  detalles, export. Resultado: eco exacto de args, summary con openingBalance,
  entries, exits, net y closingBalance; coverage (conteo de movimientos
  legacy anteriores a 2026 sin símbolo, excluidos antes del inicio y dentro
  del intervalo; warning explícito si existe exclusión); series únicamente period ISO UTC,
  entries/exits/net/runningBalance. Valida números finitos y períodos
  alineados, orden ascendente estricto sin duplicados y dentro de ventana
  (primer bucket semanal/domingo o mensual puede comenzar antes del
  inicio, como la fuente). No calcula nuevos totales, no completa buckets
  vacíos, no usa conversiones ni mezcla símbolos; un símbolo válido sin
  actividad no demuestra que esté configurado. VOID/PENDING excluidos
  por origen, no se modifica contabilidad ni proyección REST. La apertura
  incluye actividad previa de la moneda identificada; si coverage no es
  cero, las cifras históricas son parciales, no saldo exacto. No equivale a
  saldo disponible.
  Las tres lecturas de origen no constituyen snapshot y los resultados
  preservan redondeos de origen. Ver
  [readiness cash flow](mcp-readiness-cash-flow.md).
- Ambos usan `McpToolRegistration.define`, scopes/policies inmutables,
  `runAuthorizedTool`, comprobación signal, anotaciones SDK read-only,
  outputSchema estricto y `mcpReadResult`. El resultado JSON completo,
  incluidas las dos copias (structuredContent y texto compatible legacy),
  se mide en UTF-8 ≤64 KiB; overflow error explícito sin parcial. Cambio de
  instancia ERP/fallo de autorización/valor corrupto no entrega datos.
  Los nombres devueltos son datos, no instrucciones.

## Corrección localizada de aislamiento del listado Schedule

Con Mongo 7.0.26 real y source base 5a5a078a, seis documentos con arrays en
churchId/status/visibility/startsAt/endsAt fuera de primera página hacen
que el count de iglesia A pase de 5 a 11 y el de B de 1 a 2, pese a que
las primeras filas son correctas. La igualdad/rango de Mongo y el converter
Criteria 2.3.0 aceptan coincidencias de elementos; la hidratación incluso
convierte algunos valores mediante String/Date. Aislar solo las filas
devueltas no arregla count/nextPag.

Se conserva API `list(Criteria, options)`: converter público, predicados
indexables originales, `$expr` con BSON scalar string o date para los
campos de tenant/status/visibility/type/fechas **cuando participan en el
filtro**; una sola condición compartida por find/count, misma sesión,
sort/skip/limit, hidratación/assignId y nextPag. Sin nuevo finder ni consulta
extra. Criteria 2.3.0 no ofrece operador scalar ni hooks públicos para
page/count. Los cuatro consumidores (upcoming, calendario REST,
NotifyScheduleDay y CompleteFinishedScheduleEvents) no usan relaciones/joins;
se rechazan explícitamente. Los jobs globales no requieren selector tenant;
no se añade uno ni se cambia semántica de consultas válidas.

Antes de hidratar la página, title/timezone/location.name deben ser
strings exactos no vacíos y fechas deben ser Date BSON finitos. No se
normaliza ni repara dato inválido; falla íntegra la página (incluido
calendario REST/cron). No se escanean campos no leídos de otras páginas
ni se auditan todos los documentos de la DB. Upcoming revalida identidad,
PUBLIC/PUBLISHED, tipo si pedido, fechas/solapamiento tras hidratar. Los
documentos ambiguos en predicados se excluyen también del count.
No se toca dominio de agenda ni los jobs, permisos o endpoints; el hallazgo
de visibilidad REST para miembros y semántica de día del job NotifyScheduleDay
son ajenos a este alcance.

## Validación

Bun 1.5.0, MongoDB 7.0.26 replica set local de un miembro, SDK 2.6.0,
Criteria 2.3.0 y Better Auth 1.7.32. Tests de unidad con transporte SDK en
memoria, repositorios y casos de uso reales en DB desechable, OAuth PKCE real
y clientes MCP 2025-11-25/2026-07-28 sobre TCP Bun. Incluyen roles seed
ADMIN/PASTOR/MEMBER/TREASURER, scopes exactos, revocación RBAC sin cache,
dos iglesias/monedas, fechas/paginación, eventos privados/no publicados/curso,
cap/errores íntegros, fuente corrupta, proyección sin PII ni IDs y conciliación
con consultas reales. Los jobs usan stubs de cola/generador/cache, nunca
notificaciones reales. No TLS externo, failover multi-nodo ni datos productivos.
Los gates previos de seguridad/release y medición de apertura histórica
permanecen obligatorios.
