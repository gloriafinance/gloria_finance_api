# MCP-DEV-02.2A · Infraestructura OAuth del proveedor

Se incorpora Better Auth y OAuth Provider **1.7.32**, con Mongo adapter oficial 1.7.32. Esta fase prepara la infraestructura, la autenticación de Gloria y el preregistro interno. **No expone un handler, ninguna ruta OAuth/MCP ni permite emitir código/token**. La instancia Better Auth y su API genérica son privadas en tiempo de ejecución; solo se exponen métodos internos específicos de login, metadata, preregistro y cierre. No se modifica app/bootstrap/REST.

## Identidad

`AuthenticateMcpUser` delega en el caso de uso existente `MakeLogin` (contraseña bcrypt, usuario activo) y `ResolveMcpIdentity` (usuario e iglesia activos) con los repositorios existentes. No hay otra fuente de contraseña, signup o reutilización de JWT REST. El login utiliza el plugin oficial de endpoint interno de Better Auth, con cookie de sesión segura/HttpOnly de prefijo propio y sin caché de cookie. La colección de usuario del proveedor contiene solo el userId estable de Gloria como _id y los campos obligatorios sintéticos (nombre constante y hash del userId como email reservado .invalid, sin correo real, churchId ni contraseña); no hay cuenta/password duplicados. No se confía en información de usuario enviada por el cliente.

## Persistencia

`McpOAuthStorage` abre un único MongoClient propio para el proveedor en la base **<base ERP>_mcp_oauth**. No utiliza `bk_users` ni las colecciones ERP para almacenar sesiones, clientes, códigos, consentimientos o tokens. El URI se inyecta explícitamente, sin defaults de producción en el repositorio. Debe apuntar al cluster/base ERP para derivar el namespace; sus permisos de conexión deben permitir solo las operaciones necesarias en el namespace OAuth. El cliente dedicado fija primary, readConcern majority y writeConcern majority+journal con timeout de confirmación de 5 segundos, independientemente de defaults del URI ERP. Replica set con primary y sesiones es requisito; el adapter oficial se instancia con `transaction: true`. Se conserva conexión/pool único durante su ciclo de vida y se cierra explícitamente.

La preparación de la nueva base es idempotente: se crean y verifican explícitamente los índices de Better Auth 1.7.32 (incluyendo email sintético, sesión/token, clientId, resourceId y relación client-resource única) antes de levantar el proveedor. Una definición incompatible aborta el arranque; no se depende del indexado asíncrono del adapter que puede solamente advertir. Luego se comprueba que el recurso se persistió con la política exacta pues el seed oficial también puede advertir y continuar. No hay backfill ni cambio de esquema ERP; futuras modificaciones del esquema OAuth requieren migración/versionado explícitos. Operaciones nativas Mongo exclusivas para administración de índices/topología. El acceso a tablas del proveedor usa exclusivamente su adaptador oficial, no nuevos repositorios de consultas de dominio. Las consultas ERP siguen `one`/Criteria según el estándar vigente.

## Configuración y preregistro

Config explícita: URI Mongo, issuer HTTPS con path (sin query/fragment/credenciales), recurso HTTPS exacto, URLs reales HTTPS de login/consent, scopes permitidos (incluido offline_access, no openid), secreto propio de alta entropía de al menos 32 caracteres (generado fuera del repositorio, no el secreto del JWT REST), lista explícita de userIds operadores. No se guardan valores productivos ni credenciales en Git.

El proveedor restringe grants a authorization_code y refresh_token, opacos con almacenamiento hasheado, PKCE obligatorio, consent obligatorio, resource por cliente y metadata estándar, sin client_credentials, DCR o CIMD. El método interno de preregistro llama al endpoint **server-only** oficial adminCreateOAuthClient y sus clientPrivileges/resourcePrivileges: exige sesión del proveedor de un operador allowlist, identidad Gloria vigente y vínculo con el recurso exacto. No hay bypass por superuser; los demás endpoints de administración no están disponibles. El operador valida callback, tipo de cliente, método auth y scopes permitidos; el SDK valida la sintaxis/transporte de redirect. Los secretos de clientes confidenciales se entregan solo una vez al operador; Better Auth los cifra en almacenamiento al operar sin JWT plugin. No se devuelven los secretos del almacenamiento.

El **verificador confidencial** es un cliente server-owned marcado con metadata `gloria_client_kind=resource-verifier`; usa client_secret_post. El SDK 1.7.32 exige al preregistrarlo un grant soportado y callback incluso cuando su propósito exclusivo es introspection. Se registra el callback HTTPS real suministrado por el operador, no uno inventado; su clientId se genera en el servidor. **Gate B**: bloquear by clientId/metadata verificada cualquier authorize/token/consent/refresh para ese cliente, antes de llamar al proveedor; nunca tratarlo como host. A no permite ninguna de esas operaciones para ningún cliente.

## Gates siguientes

B implementa intento durable por ID server-side, asociación con el grant exacto, TTL y CAS/consent/cancelación/revocación, bloqueo de callbacks antiguos y endpoints administrativos/de consentimiento que eludan la autoridad de Gloria, checks de código/refresh/introspection con recurso/issuer/scope/identidad. A no simula esos mecanismos. 02.3 mantiene los requisitos de control de frontera, auditoría, rate limits y garantía de lecturas actuales de identidad/RBAC (la política del URI ERP sigue sin modificarse). Ninguna ruta se monta hasta completar esos gates. No hay DCR/CIMD hasta decisión explícita y verificación SSRF. La prueba replica set local single-node no verifica failover multinodo ni despliegue real.

## Pruebas

```bash
MONGO_TEST_URI='mongodb://127.0.0.1:27017/?replicaSet=rs0' bun test test/SecuritySystem/infrastructure/McpOAuthProvider.integration.spec.ts
```

Solo Mongo replica set desechable y aislado. Las pruebas crean dos bases sintéticas únicas (ERP de prueba y namespace OAuth) y las eliminan al terminar. Ejercitan autoridad MakeLogin real con bcrypt, sesiones/proyección, denegaciones, metadata, preregistro y rollback real de una transacción del SDK provocando un fallo de escritura del vínculo de recurso, validación de índices y ausencia de código/token. El URI de la prueba conserva w=1/readPreference=secondaryPreferred; las escrituras de preparación de fixtures deben confirmarse por majority para que no afecten resultados.
