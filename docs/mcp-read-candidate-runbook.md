# MCP-DEV-04.4 · Catálogo real de lectura y runbook local

El candidato se compone internamente, no se monta en bootstrap, no se abre
listener productivo, no cambia OAuth/REST, no se registra ningún host ni
se ejecuta ninguna migración productiva. Las seis funciones existentes se
conectan mediante DI manual a sus casos de uso/repositorios reales singleton.
No hay callback sintético, query adicional, caché, token alternativo ni reloj
inyectado en la composición de producto.

```ts
import {
  createGloriaMcpReadCatalog,
  MCP_READ_OAUTH_SCOPES,
} from "@/SecuritySystem/infrastructure/mcp/GloriaMcpReadCatalog"
import { McpHttpBoundary } from "@/SecuritySystem/infrastructure/mcp/McpHttpBoundary"

// config se construye explícitamente con los parámetros del operador;
// incluir connectionsPage HTTPS del mismo origen (DEV05.2).
// la identidad del usuario/tenant no forma parte del catálogo ni de los args.
const boundary = await McpHttpBoundary.open(
  { ...config, oauth: { ...config.oauth, scopes: [...MCP_READ_OAUTH_SCOPES] } },
  createGloriaMcpReadCatalog()
)
// El dueño de la futura composición debe cerrar boundary al apagar.
await boundary.close()
```

El array de registros y `MCP_READ_OAUTH_SCOPES` son inmutables. La lista
exacta es la de [políticas DEV-04.1](mcp-read-catalog.md) más
`offline_access` técnico, no una séptima herramienta. No añadir scopes
fantasma a config. La frontera genérica se conserva: rechaza antes de
abrir seguridad si falta scope de cualquier registro (y config OAuth si
falta offline_access). Configurar capacidades no equivale a preregistro,
consentimiento ni asignación de permisos; en cada call se requieren grant
activo y RBAC vigente. Ver los contratos de [finanzas](mcp-financial-read-tools.md)
y [agenda/flujo](mcp-agenda-cash-flow-tools.md).

## Ejecutar local, datos exclusivamente sintéticos

Requisitos: Bun 1.5.0; MongoDB Community 7.0.26 (binario `mongod` en PATH).
SDK 2.6.0, Criteria 2.3.0, Better Auth 1.7.32 fijados por bun.lock. Desde
checkout de la rama de integración en directorio aislado, **nunca** usar
URI/credenciales/DB de producción ni ejecutar `bun migrate` o `bun src/app.ts`.
Estos comandos arrancan un replica set de un único miembro en un puerto
libre de loopback y un dbpath desechable; si el puerto ya está ocupado
elegir otro en todas las referencias, no detener servicios ajenos.

```bash
bun install --frozen-lockfile
bun test test/SecuritySystem/infrastructure/GloriaMcpReadCatalog.spec.ts

# En una shell local (bash), puerto 38147 libre.
(
  set -e
  unset MONGO_URI MONGO_TEST_URI
  DATA="$(mktemp -d)"
  mongod --dbpath "$DATA" --bind_ip 127.0.0.1 --port 38147 \
    --replSet gloria_mcp_local --nounixsocket \
    --setParameter diagnosticDataCollectionEnabled=false \
    --wiredTigerCacheSizeGB 0.25 --logpath "$DATA/mongod.log" &
  PID=$!
  trap 'kill "$PID" 2>/dev/null || true; wait "$PID" 2>/dev/null || true' EXIT
  sleep 3
  bun -e 'import { MongoClient } from "mongodb"; const c = await new MongoClient("mongodb://127.0.0.1:38147/?directConnection=true&serverSelectionTimeoutMS=5000").connect(); try { await c.db("admin").command({ replSetInitiate: { _id: "gloria_mcp_local", members: [{ _id: 0, host: "127.0.0.1:38147" }] } }); } finally { await c.close(); }'
  export MONGO_TEST_URI='mongodb://127.0.0.1:38147/gloria_synthetic?replicaSet=gloria_mcp_local&serverSelectionTimeoutMS=10000'

  # Dos eras completas, sin callbacks sintéticos ni reloj sustituto en tools.
  bun test test/SecuritySystem/infrastructure/McpHttpBoundary.integration.spec.ts -t 'exercises the real six-tool catalog'

  # Regresión de todas las fronteras incluyendo fixtures de fallos.
  bun test test/SecuritySystem/infrastructure/McpHttpBoundary.integration.spec.ts
  bun test test/SecuritySystem/infrastructure/McpSecurity.integration.spec.ts
  bun test test/SecuritySystem/infrastructure/McpOAuthProvider.integration.spec.ts
  bun test test/SecuritySystem/infrastructure/McpGrantMongoRepository.integration.spec.ts
)
```

El test crea una DB ERP única y su namespace `_mcp_oauth`, fija concerns
y timeouts exigidos, siembra dos iglesias y roles/usuarios sintéticos,
preregistra en ese namespace únicamente un host fixture y verificador,
ejecuta login, consentimiento y token PKCE reales y abre un adapter Bun
TCP efímero en **127.0.0.1**. El host lógico
`https://gloria.example.test/mcp` nunca se resuelve públicamente: un fetch
local de la prueba simula únicamente el salto de edge de confianza.
No hay TLS real ni host externo; el listener y pools cierran y las dos
bases de prueba se eliminan al finalizar. El dbpath del Mongo recién
creado queda local para inspección; eliminar solo ese directorio
desechable cuando ya no se necesite.

Se comprueban respuestas de metadata AS/PRM con exactamente los siete
scopes; SDK 2025-11-25 y 2026-07-28 listan los seis permitidos, ejecutan el
catálogo real con ADMIN y PASTOR en las dos iglesias, y los resultados
cuadran con las semillas. Se verifica cap, schemas estrictos, scopes
parciales aunque el RBAC autorice, cambio de rol MEMBER, desconexión
interna A sin afectar B y nuevo grant estrecho sin revivir el antiguo.

El command monitoring durante list/call de tokens ya emitidos observa
lecturas reales de las colecciones ERP de negocio y seguridad, rechaza
cualquier comando no lector (incluyendo agregaciones con $out/$merge).
Los `createIndexes` de inicialización perezosa ya existentes se
contabilizan aparte como DDL, no como movimiento/cambio de datos.
La prueba **no** afirma un Mongo read-only global: el login actualiza
lastLogin del usuario ERP según su CAS existente; el ciclo de grants
escribe sus intentos/grants ERP y el proveedor mantiene sesiones,
consentimientos, códigos y tokens en el namespace OAuth dedicado. Estas
operaciones de login/consent/token/disconnect quedan fuera de la ventana
de observación de herramientas.
Los cambios intencionales del fixture para probar errores no son acciones
de las tools. No se agrega ningún mecanismo de persistencia.

## Ejemplos de las seis llamadas en el fixture

Se entregan por SDK con `client.callTool({name, arguments})` y retornan
`structuredContent` más el mismo JSON en texto (legacy). Los siguientes
son resultados sintéticos del tenant A; no copiar un ID de iglesia/token,
ni se acepta en args. Las arrays monetarias no tienen orden contractual
por símbolo y nunca se combinan monedas:

| name | arguments | Resultado sintético (resumen; los DTO completos están en el test) |
|---|---|---|
| get_church_context | `{}` | `{"name":"Synthetic Church A","effectiveLanguage":"es-VE","effectiveTimezone":"America/Caracas"}` |
| get_account_balances | `{}` | Tres cuentas activas, `totalsByCurrency: [{"symbol":"R$","balance":1051},{"symbol":"US$","balance":80}]` |
| get_financial_summary | `{"year":2026,"month":12}` | `resultByCurrency`: R$ income 100.25, expenses 40.25, net 60; US$ 30, 5.5, 24.5. Maestros competencia: R$ net 500, US$ net 25. No representan saldos disponibles. |
| list_financial_records | `{"startDate":"2026-12-01","endDate":"2026-12-31","page":1,"perPage":2}` | `count:7,nextPag:2`; filas OUTGO/CLEARED R$40.25 y INCOME/PENDING R$600 con fecha UTC y concepto. PENDING no es realizado. |
| list_upcoming_events | `{"to":"<ahora + 24h en ISO UTC ms Z>","page":1,"perPage":20}` | `from` capturado por servidor; 2 eventos PUBLIC/PUBLISHED, uno en curso y otro próximo. Title, type, start/end, timezone, location.name; texto de título literal como dato. |
| get_cash_flow | `{"symbol":"R$","startDate":"2026-11-02","endDate":"2026-11-30","groupBy":"week"}` | `summary:{"openingBalance":50,"entries":920,"exits":5.25,"net":914.75,"closingBalance":964.75}`, 3 buckets UTC sparse; sin forecast. |

El tenant B tiene contexto distinto, una cuenta US$ 999, resumen US$ net
77, un registro US$77, un evento público distinto y flujo R$ de 77 en el
rango. No se usan datos de iglesia real. Un nombre/título que parece
instrucción es únicamente texto de negocio. No hay ejecución de acción a
partir de dicho texto. El cap 64 KiB devuelve error sin ningún dato parcial.

## Gates pendientes antes de DEV-05/producción

- UI real de login y consentimiento **same-origin**, consentimiento
  granular de scopes, sin preselección/scope implícito, CSP/CSRF y
  experiencia error/cancelación; gestión de cuenta y disconnect seguro,
  sin endpoint genérico proveedor. El test usa HTTP sintético y la
  desconexión interna, no demuestra páginas reales.
- Preregistro administrativo de hosts reales: redirect HTTPS exacto,
  credenciales del verificador SSR, allowlist y operación auditable.
  Validar cada host real con OAuth/PKCE y metadata/SDK/UX propios
  (ChatGPT, Claude, Meta, Codex u otros): solo se comprobaron dos
  protocolos con clientes SDK, **ninguno** de esos hosts reales.
  No DCR/CIMD ni introspection/admin público.
- TLS edge efectivo, reverse proxy trusted loopback y sobrescritura de
  headers, puerto interno inaccesible, rate limit distribuido, límites de
  concurrencia/tamaño/deadline y medición de latencia (apertura de cash
  flow recorre historia del tenant). Prueba de failover real/topología
  y credenciales Mongo de mínimo privilegio, primary/majority y
  revocaciones confirmadas majority+journal en escritores.
- Provenance histórica de moneda: la migración antigua imputó R$ sin
  evidencia de origen; auditar los registros/maestros históricos afectados
  antes de promover lecturas como cifras verificadas. No reconstruir ni
  cambiar esas cifras automáticamente.
- Release operacional acordado: backend main activa automáticamente
  deploy/migrate; rama de integración no despliega. La migración aditiva
  de lastUpdate conserva lastMove histórico; exige validación previa,
  ausencia de escritores legacy, despliegue conjunto
  con consumidor web canónico y un plan de rollback de código (sin down
  ni reversión automática de datos). Se recomienda un snapshot restaurable
  y se debe documentar su disponibilidad antes de liberar. No mergear main ni abrir PR frontend que dispara
  preview con credenciales productivas sin coordinación.
  No se prepara ni ejecuta esa liberación aquí.

Este candidato es lectura de seis operaciones; no está disponible en
producción y no habilita modificaciones financieras.
