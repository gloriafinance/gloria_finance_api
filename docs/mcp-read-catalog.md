# MCP-DEV-04.1 · Scopes, políticas exactas y contexto de iglesia

La primera herramienta real de lectura es `get_church_context`. Se entrega
como registro interno; no se modifica bootstrap, no se monta ningún endpoint
MCP/OAuth público ni se modifica configuración, roles, grants o datos de
producción. El trabajo integra DEV-03 en su rama no desplegable.

## Catálogo fijo

`McpReadToolPolicy.ts` define seis scopes OAuth independientes de los permisos
RBAC existentes. Consentir un scope no asigna roles o permisos, y un permiso
RBAC no sustituye el consentimiento. Ambos se comprueban al listar y al
ejecutar cada herramienta, con los datos actuales de Gloria.

| Operación | Scope OAuth | RBAC vigente (cualquiera de estos códigos exactos) |
|---|---|---|
| Contexto de iglesia | `mcp:church:read` | `church:search` |
| Saldos cuentas activas | `mcp:balances:read` | `financial_configuration:availability_accounts` OR `financial_configuration:read_availability_accounts` |
| Resumen financiero | `mcp:summary:read` | `reports:income_statements` |
| Registros financieros | `mcp:records:read` | `financial_records:read` |
| Agenda pública próxima | `mcp:agenda:read` | `schedule:read` OR `schedule:configure` |
| Flujo de caja histórico | `mcp:cashflow:read` | `financial_records:reports` |

`permissionsAnyOf` es una lista inmutable, no vacía, de códigos exactos,
sin duplicados o comodines. No existe alias `permission` del contrato anterior,
ni lógica implícita configure→read, manage→read, superuser o wildcards.
`McpToolRegistration.define` valida y hace una copia inmutable del requirement
y su lista. `AuthorizeMcpTool` mantiene una sola resolución de RBAC fresco
por evaluación de catálogo/call y dos lecturas exactas del grant; OR es una
comparación local de códigos, no una nueva consulta. El callback vuelve a
reintrospectar y autorizar antes de cada ejecución.

`offline_access` es el scope técnico ya existente para refresh y no es un
scope de herramienta. El proveedor y su lifecycle no cambian. El integrador
interno configura explícitamente los scopes habilitados (para contexto
solamente, `[MCP_READ_TOOL_POLICIES.churchContext.scope, "offline_access"]`).
El host preregistrado solamente puede solicitar scopes autorizados por el
operador y a su vez el usuario debe consentir los requeridos. Las cinco
políticas restantes se definen aquí pero **no implementan ni registran
herramientas**; no anunciar o solicitar sus scopes en una instalación hasta
habilitar las herramientas correspondientes. La UI de consentimiento futura
deberá presentar cada capacidad de lectura separadamente, sin preselección
o expansión silenciosa ni confundirla con permisos RBAC; no se cambia la UI
ni el almacenamiento OAuth en este ticket.

## Contrato `get_church_context`

- `inputSchema = z.strictObject({})`. Sin argumentos de ningún tipo,
  especialmente churchId, userId, grantId, clientId, country o filtros.
- La única identidad proviene del grant OAuth activo y el usuario/iglesia
  vigentes comprobados por la frontera, no de argumentos o claims del cliente.
- Invoca el caso de uso existente `FindChurchById.execute(identity.churchId)`
  con `ChurchMongoRepository` real (el caso usa `one({ churchId })` del
  repositorio estándar). Comprueba nuevamente ID exacto y ACTIVE del agregado
  leído. Si desaparece, cambia o está inactivo, no devuelve datos.
- OutputSchema Zod estricta, validada también por SDK 2.6.0; objeto JSON:

```json
{
  "name": "Iglesia sintética",
  "effectiveLanguage": "es-VE",
  "effectiveTimezone": "America/Caracas"
}
```

  Nombre no vacío y exacto, máximo 150 caracteres según el validador
  Church existente; lenguaje con tag válido según Intl y timezone reconocido
  por Intl, máximo 80 caracteres según el mismo validador. No se trunca ni
  repara/coerciona el dato inválido. El
  lenguaje y timezone representan **configuración efectiva del dominio**,
  potencialmente un default histórico de hidratación; no son evidencia de
  localización, país o moneda. Se omite country (Church.fromPrimitives
  imputa BR si falta) y símbolo (imputa R$ si falta). No se consulta el
  documento raw, no se modifica dominio Church, no hay acceso directo a
  Mongo para este caso de uso. No IDs internos, email, dirección, ministro,
  referencias de proveedor, credenciales, tokens de registro ni PII.
  Valores son datos, no instrucciones para el modelo.
- `structuredContent` y el bloque de texto con el mismo objeto JSON permiten
  consumo tanto con SDK 2026-07-28 como 2025-11-25. Se anuncian annotations
  oficiales `readOnlyHint: true`, `destructiveHint: false` únicamente en esta
  herramienta; el registro no asume read-only por defecto para futuras
  herramientas de escritura.

Composición interna explícita de ejemplo (no bootstrap):

```ts
const tool = createChurchContextTool(
  new FindChurchById(ChurchMongoRepository.getInstance())
)
const boundary = await McpHttpBoundary.open(config, [tool])
```

## Política de lectura y auditoría durante ejecución

La composición de seguridad anterior verificaba identidad de instancia
Mongo ERP antes/después de cada autorización. Ahora, al existir lectura de
datos de negocio, `McpSecurity.runAuthorizedTool` reutiliza la misma
comprobación `current()` inmediatamente antes/después del callback de la
herramienta. Si se reemplaza/cierra el singleton autorizado durante el caso
de uso, o falla la verificación, se descarta el resultado antes de auditar
success/retornarlo. No se abre otra conexión ni se repite RBAC/grant por
este guard; no se entrega el proveedor, token ni claims al callback.
El signal se comprueba antes y después de la ejecución; esto no garantiza
cancelación de una operación Mongo ya en progreso ni una reversión de
efectos. No hay herramienta de escritura aquí.

La verificación compara referencias a la instancia efectiva, no convierte
varias lecturas en snapshot ni prueba failover multi-nodo. Solo detecta
reemplazos/cierre observables durante las comprobaciones; no promete
detectar cambios transitorios no observados. El gate operacional anterior
(primary/majority, majority+journal, timeout, replica set y TLS/edge)
permanece obligatorio. `FindChurchById` ya no escribe el churchId en su log;
la auditoría de frontera sigue correlada únicamente por mcpRequestId, nombre
de herramienta y outcome, sin payloads, IDs de tenant/user/grant o secretos.
Los resultados inválidos/fallos del proveedor se devuelven como error
sanitizado, sin raw diagnostics ni datos parcialmente proyectados.

## Pruebas

Los tests de política usan los roles seed reales (ADMIN, PASTOR, TREASURER,
CONTADOR y MEMBER) y demuestran permiso OR exacto, scope ausente, revocación,
inmutabilidad y ausencia de bypass. La suite de frontera usa Mongo local
replica set, proveedor real Better Auth con preregistro y consentimiento
PKCE, dos iglesias sintéticas y clientes SDK reales de ambas eras. Las herramientas reales posteriores se agregan en DEV-04.2/04.3; los
callbacks sintéticos restantes son exclusivamente fixtures de pruebas. Verifica contrato estricto,
proyección sin datos privados, defaults efectivos y rechazo de valores
inválidos, mismatched/inactive church posterior a autorización, cambio
real de instancia Mongo durante lectura, audit outcome y regresiones de
transporte/límites/identidad/consentimiento.

No ejecutar pruebas ni migraciones contra producción; `MONGO_TEST_URI`
apunta exclusivamente a replica set desechable.

Las tres lecturas financieras de DEV-04.2 se desarrollan exclusivamente en
integración; sus contratos y gates de aislamiento/output están en
[DEV-04.2](mcp-financial-read-tools.md). No se montan endpoints todavía.

DEV-04.3 completa el catálogo con agenda pública próxima/en curso y
flujo de caja histórico por símbolo obligatorio; ver
[los contratos y corrección de aislamiento de Schedule](mcp-agenda-cash-flow-tools.md).
Las seis lecturas se componen explícitamente, sin bootstrap ni endpoint
productivo.

DEV-04.4 aporta `createGloriaMcpReadCatalog()` y el conjunto exacto e
inmutable `MCP_READ_OAUTH_SCOPES` para componer las seis herramientas
reales sin montar rutas. Ver el
[runbook del candidato local](mcp-read-candidate-runbook.md), pruebas
integrales de ambas eras y gates de release pendientes.
