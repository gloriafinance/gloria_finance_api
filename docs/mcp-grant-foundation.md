# MCP-DEV-02.1 · Identidad, consentimiento y autorización

Esta entrega añade únicamente el fundamento DDD de seguridad en `SecuritySystem`. No monta rutas, no incorpora el servidor OAuth ni emite tokens. No registra herramientas comerciales ni modifica el arranque, login o autenticación REST.

## Grant de Gloria

`mcp_grants` es una colección separada, sin credenciales ni duplicación de usuarios. La generación tiene un UUID opaco producido en el servidor y una asociación inmutable `userId + churchId + clientId`.

- `ProvisionMcpGrant`: crea un PENDING con la iglesia obtenida del usuario autenticado de Gloria y los scopes solicitados; no devuelve una generación previa.
- `ActivateMcpGrant`: requiere **la referencia exacta** y los scopes del consentimiento verificado por la futura capa OAuth. Comprueba identidad vigente, estado y pertenencia. Puede conservar o estrechar los scopes pendientes, nunca ampliarlos. PENDING no autoriza.
- `RevokeMcpGrant`: recibe una referencia específica, previamente autorizada por el llamador; puede revocar un PENDING o ACTIVE aun con usuario o iglesia inactivos. REVOKED es irreversible y las repeticiones sobre el mismo ID no afectan a una nueva generación. Un CAS de revocación sin modificación solo se reconoce como éxito después de confirmar que la referencia exacta sigue REVOKED mediante una lectura linealizable.
- `AuthorizeMcpTool`: recibe un contrato interno de token ya verificado, no el token bruto ni los argumentos MCP. Valida el grant ACTIVE exacto, asociación, scopes del token contenidos en el grant, scope requerido y al menos un permiso RBAC vigente de la política exacta server-owned (ver [catálogo DEV-04.1](mcp-read-catalog.md)). Devuelve solo identidad de usuario/iglesia. No hay bypass superuser. Relee el grant al terminar las consultas de identidad/RBAC para cerrar la ventana de una desconexión durante esas consultas; no promete cancelar una operación que ya fue autorizada.

La identidad se consulta por ID en los repositorios existentes; un usuario o iglesia inexistente/inactivo, una iglesia no ACTIVE o una asociación distinta hacen fallar la autorización. En el modelo actual el usuario no cambia de iglesia mediante el caso de uso de actualización. Cualquier futura operación de traslado debe revocar sus grants existentes antes de cambiar el tenant; no debe hacerlos revivir si vuelve a la iglesia anterior.

`AuthorizationService.resolveAuthorizationFresh` usa exactamente el cálculo RBAC vigente de REST, sin leer ni escribir su caché. REST conserva su TTL, claves, invalidación y comportamiento.

## Integridad en MongoDB

La migración `20261228120000-add-mcp-grant-unique-indexes.js` usa la extensión configurada por migrate-mongo. Crea el índice único sobre grantId. La migración posterior `20261229163000-split-mcp-grant-live-binding-index.js` instala el índice único parcial sobre userId/churchId/clientId/status (PENDING o ACTIVE) antes de retirar el índice histórico sin status. Por tupla permite exactamente un PENDING y un ACTIVE. El repositorio sigue la convención `MongoRepository` y verifica esas mismas definiciones mediante el hook existente de índices. El contrato de lectura es `one({ grantId })` (ausencia = null), y las lecturas de identidad reutilizan `one({ userId })` y `one({ churchId })` de sus repositorios existentes. Para listas, usar `Criteria/list`; no introducir findBy... ni filtros genéricos nuevos. El override acotado de `one` en grants es necesario porque la versión 2.3.0 de la librería no permite configurar read preference/read concern/maxTimeMS en su `one`; se rechazan filtros distintos y opciones adicionales, no se ignoran. Se mantiene el driver nativo únicamente para ese lookup de seguridad, CAS y creación de índices. No hay backfill: la activación por consentimiento usa una transacción para revocar el ACTIVE anterior de la misma tupla y activar el PENDING exacto mediante CAS; una revocación explícita sigue siendo CAS de un solo documento. La operación concurrente perdedora no encuentra/reutiliza un grant ni hace upsert. Los REVOKED se conservan como tombstones y no ocupan el índice parcial.

Las operaciones del repositorio fijan explícitamente journal + mayoría en escrituras (y creación de índices), y para el lookup exacto del grantId único/inmutable se utiliza primary + read concern linearizable. Ambos límites de espera de confirmación/consulta son 5 segundos. Así, una revocación confirmada no depende de la configuración de lectura/escritura del URI REST, y una consulta posterior no debe ver un estado anterior. MongoDB debe ser un replica set con WiredTiger y mayoría disponible; una falla de confirmación o lectura se propaga, no se traduce en permiso. [Garantías de linearizable read concern](https://www.mongodb.com/docs/manual/reference/read-concern-linearizable/). La prueba single-node valida los comandos reales, no demuestra failover multi-node.

El sistema no tiene un estado ACTIVE sin una transición explícita de consentimiento. La expiración de intentos OAuth no se inventa en esta entrega: es un gate obligatorio de 02.2. Antes de crear otra generación, la capa trusted debe revocar el PENDING abandonado o expirado por su ID exacto (CAS), verificar la correlación y rechazar cualquier intento caducado, no reabrirlo ni generar un ID desde un callback anterior. No permitir que pendientes bloqueen indefinidamente nuevas autorizaciones. Una nueva autorización no sobreescribe scopes ni revoca silenciosamente una generación existente; requiere una decisión explícita sobre el ID anterior.

## Gates de MCP-DEV-02.2 / 02.3

- **02.2:** integrar Better Auth con almacenamiento aislado, preregistro, PKCE S256, resource/audience, opaque tokens e introspección; asociación inmutable a la identidad existente sin contraseñas duplicadas. Verificar el consentimiento y su correlación persistida por intento de autorización, TTL, anti-replay, generación estable en código/refresh/introspection. Nunca aceptar grantId/iglesia/scopes como prueba aportada por el cliente. Bloquear endpoints directos de update/delete-consent que eludan la revocación de Gloria. Validar revocación de access/refresh, reconsentimiento y concurrencia incluyendo carreras con activación/revocación.
- **02.3:** solo después de 02.2, verificar token/issuer/resource/expiry/client y usar el contrato interno `VerifiedMcpToken` con claims verificados y scopes MCP; aplicar la política de scope y permiso definida por cada herramienta, no por argumentos. Fallar cerrado ante datos inválidos, revocaciones y fallos de infraestructura, distinguiendo indisponibilidad de credenciales inválidas. Verificar que las lecturas de usuario, iglesia y RBAC no usan una réplica atrasada: omitir la caché de aplicación no basta si la política del URI lee secundarios. Implementar requisitos de frontera en [fundamento del transporte](mcp-transport-foundation.md), incluido host/origen, CORS, límites, rate limiting, auditoría y apagado. No montar MCP mientras esos gates no estén satisfechos.

## Validación

```bash
bun test test/SecuritySystem/applications/mcp/McpGrant.spec.ts
MONGO_TEST_URI='mongodb://127.0.0.1:27017/?replicaSet=rs0' bun test test/SecuritySystem/infrastructure/McpGrantMongoRepository.integration.spec.ts
```

Ejecutar integración aparte con un MongoDB replica set local desechable, nunca contra producción. Sin MONGO_TEST_URI se omite siguiendo el patrón de pruebas de integración del repositorio. La prueba usa una base de datos única y la elimina al terminar; comprueba índices reales, comandos con concern explícito sobre un URI de prueba menos estricto, provisión concurrente, un único CAS de activación, revocación concurrente, reconsentimiento y rechazo de expansión.

El fundamento del proveedor aislado se describe en [MCP-DEV-02.2A](mcp-oauth-provider-foundation.md). No se habilita todavía ninguna ruta de autorización, consentimiento ni emisión de tokens; se completarán los gates en 02.2B y 02.3.

La implementación interna de consentimiento/correlación y tokens de 02.2B se describe en [ciclo OAuth y grant](mcp-oauth-grant-lifecycle.md). No se monta una ruta productiva hasta 02.3.
