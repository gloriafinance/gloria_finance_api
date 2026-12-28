# MCP-DEV-02.3A · Compose security y política de lecturas vigentes

Esta entrega prepara la única composición interna para la futura frontera HTTP (`McpSecurity.open(config)`); no modifica bootstrap, REST, URI del proceso ni monta endpoints. La composición construye manualmente las dependencias reales de `MakeLogin`, `ResolveMcpIdentity`, `McpAuthorizationLifecycle`, `AuthorizeMcpTool` y `AuthorizationService` sobre los repositorios singleton existentes. Usa `resolveAuthorizationFresh` sin leer/escribir cache REST; reutiliza la misma configuración singleton de cache, no abre un pool adicional dedicado a MCP. No hay bypass por `isSuperUser`. La implementación del proveedor sigue siendo una infraestructura interna probada de forma aislada; B utiliza `McpSecurity`, no inyecta dependencias arbitrarias ni invoca el SDK genérico.

## Política de conexión efectiva (gate de arranque)

La librería `@abejarano/ts-mongodb-criteria` 2.3.0 crea un singleton `MongoClientFactory` desde `MONGO_URI` y los repositorios heredan la política de la colección. `one`, `many` y `list` no aceptan read concern, read preference o timeout por operación; las consultas RBAC existentes (`UserAssignment`, `RolePermission`, `Permission`) también heredan la colección sin sobrescribirlos. No se añade consulta de dominio, wrapper findByX, ni se modifica la librería o sus repositorios.

Antes de abrir el proveedor, `McpMongoPolicy` inspecciona **la instancia conectada efectiva que usa el ERP**. Exige:

- `readPreference=primary`, `readConcernLevel=majority`;
- `w=majority`, `journal=true`, `wtimeoutMS` positivo de hasta 5000 ms;
- `timeoutMS` positivo de hasta 10000 ms para acotar operaciones que Criteria no permite limitar;
- replica set writable primary y sesiones por `hello`, sin `directConnection` ni load-balanced; base ERP explícita efectiva, reservando `test` (default implícito), `admin/config/local` y el sufijo `_mcp_oauth`.

Si no cumple, no se abre el proveedor ni hay permiso/token. No se modifica el URI ni la política de conexión REST. Operación debe configurar explícitamente estos parámetros en **todos** los procesos autorizados a modificar identidad/RBAC y comprobar que las escrituras de revocación quedan confirmadas por mayoría; el código valida su cliente efectivo, no inspecciona o cambia otros escritores. No se ejecuta cambio de configuración de producción en este PR. La URI de OAuth puede utilizar credenciales diferentes por mínimo privilegio: el cliente dedicado de la AS verifica, antes de preparar sus índices, el nombre de base ERP efectiva y el `hello` (setName + conjunto canónico de hosts, passives y arbiters) frente al cliente ERP. No se comparan credenciales ni se registra URI, hosts o detalles del driver. Es verificación de configuración/topología declarada por los servidores conectados, no una prueba criptográfica de identidad de cluster independiente de TLS/DNS. El adapter de AS conserva sus propios concerns explícitos y fija timeout de operación a 10000 ms, independientemente del URI.

`McpSecurity` no devuelve el proveedor subyacente. Cada operación comprueba antes y después que la referencia del `MongoClientFactory` sigue siendo la misma instancia aprobada; si se cierra/reemplaza, se rechaza sin revalidación silenciosa ni entrega de resultado. El cierre solo cierra el pool OAuth, no el cliente ERP compartido; B debe cerrar la frontera antes de apagar el ERP. No se expone ningún handler productivo aún.

## Garantías y límites

Todas las lecturas nuevas para identidad/iglesia/RBAC se ejecutan sin cache y por el primary con majority read, y los cambios confirmados por los repositorios usan majority+journal por política heredada. Los reads exactos de grant siguen `linearizable`, primary y timeout, antes/después de la comprobación de permisos. Los errores de selección/infraestructura no se convierten en autorización. Esto no convierte varias consultas sobre documentos diferentes en un snapshot linealizable, ni afirma garantía de linealizabilidad global ante una partición/failover con un antiguo primary momentáneamente activo; MongoDB explica el límite de majority y primary. Véase [read concern majority](https://www.mongodb.com/docs/manual/reference/read-concern-majority/) y [linearizable](https://www.mongodb.com/docs/manual/reference/read-concern-linearizable/). Una revocación que concurre con una operación ya en curso no es el equivalente a una revocación completada antes de la autorización. No se introduce una nueva capa de transacciones/barrera de quorum ni se exige linearizable global que rompería transacciones ERP. El gate B implementará la frontera y su auditoría/CSRF/límites, incluida sanitización de logs de login; no se habilita tráfico hasta completar B.

## Validación

```bash
MONGO_TEST_URI='mongodb://127.0.0.1:27017/?replicaSet=rs0' bun test test/SecuritySystem/infrastructure/McpSecurity.integration.spec.ts
MONGO_TEST_URI='mongodb://127.0.0.1:27017/?replicaSet=rs0' bun test test/SecuritySystem/infrastructure/McpOAuthProvider.integration.spec.ts
MONGO_TEST_URI='mongodb://127.0.0.1:27017/?replicaSet=rs0' bun test test/SecuritySystem/infrastructure/McpGrantMongoRepository.integration.spec.ts
```

Pruebas separadas por proceso (singleton MongoClientFactory), bases sintéticas descartables y cliente real Better Auth. Command monitoring confirma concerns y destino del primary para usuario, iglesia, asignaciones, vínculos de roles y permisos, sin registrar cuerpos ni credenciales. Se prueba revocación de permisos/roles pese a cache anterior y superuser, inactivación usuario/iglesia, consentimiento/preregistro/refresh denegado, configuración débil incluso con env posterior corregida, namespace/topología incorrecta y reemplazo/cierre de cliente. Un replica set de un nodo no prueba failover multinodo ni despliegue real.

MCP-DEV-02.3B usa esta composición y define la [frontera HTTP interna](mcp-http-boundary.md); sigue sin montaje productivo.
