# DEV05.2 · Gestión de conexiones propias

Composición interna de `McpHttpBoundary`, sin activar bootstrap, ruta pública
productiva ni endpoints genéricos de Better Auth. El operador configura
`connectionsPage` como URL HTTPS canónica, mismo origen del issuer/resource,
sin query, fragmento, slash final ni conflicto con login/consent, prefijo
OAuth, /mcp o metadata. De esa URL se derivan únicamente GET exacto, POST
`/login` y POST `/disconnect` (por ejemplo /connections,
/connections/login, /connections/disconnect). No aliases ni returnTo.

- GET sin sesión vigente presenta login standalone; usa
  `gloriaPreviewSession` interno (cookie firmada y sesión, lectura pura, no
  refresh/delete/cookie). POST login exige Origin exacto antes del body y
  JSON estricto {email,password}; reutiliza la autoridad ERP y login interno
  Gloria, sin OAuth query, emisión de token ni password duplicado. Resultado
  204 sin cuerpo ni Location, solo cookie de sesión SDK Secure, HttpOnly,
  SameSite=Lax, path raíz sin Domain. La cuota de credenciales es compartida
  con el login OAuth existente. Login de identidad inactiva no permitido.
- El caso `ListMcpConnections` usa `many` estándar Criteria 2.3.0, filtro
  exacto owner autenticado y ACTIVE (predicado escalar explícito evita que
  arrays ambiguos se interpreten como propietario o estado), cursor UUID v4
  canónico exclusivo `after`, orden `Order.asc("grantId")`, 20+1 filas
  máximas por página. No conteo global, offset, tenant/user/client elegido
  por navegador ni consulta paralela. Se comprueba cada resultado exacto
  incluido lookahead; fila corrupta leída aborta página, no se promete
  auditoría de filas fuera de ella. La hidratación de `McpGrant` verifica
  array de scopes RFC exactos, strings únicos no vacíos, antes de copiar;
  no transforma un string persistido en caracteres. Un grant corrupto
  impide su lectura y revocación por esta API (fallo cerrado, requiere
  reparación verificada de persistencia); un scope válido históricamente
  que no esté en catálogo sigue siendo revocable y se indica explícitamente
  que no puede mostrarse. Keyset informativo sin snapshot;
  generación inmutable única, siguiente cursor sobre última fila de la
  página, enlaces primero/siguiente. No se trunca el conjunto global.
- Se resuelve identidad ERP vigente antes/después de la lectura; solo
  `MCP_IDENTITY_NOT_ALLOWED` explícito se trata como identidad inactiva.
  Fallo de infraestructura o identidad cambiada durante lectura → 503 sin
  datos. Una sesión aún válida de identidad inactiva permite revocar lo
  propio, no consultar iglesia/finanzas. Conexiones de vinculaciones previas
  y de inactivos se separan y solo muestran nombre global de app, fecha
  UTC de autorización y disponibilidad; no scopes, iglesia, tenant, userId
  o clientId. Current muestra scopes por etiquetas existentes y aclaración
  que RBAC vigente sigue aplicando. SDK adapter lee metadatos globales
  seleccionados en batch acotado por IDs de página; cliente borrado,
  deshabilitado o inválido tiene indicador explícito de no disponible y
  puede ser desconectado. Sin secretos/tokens/credenciales/PII; únicamente
  grantId opaco del propio usuario para la acción exacta.
- POST disconnect exige sesión válida, Origin/CSRF antes del body,
  JSON estricto {grantId: UUID v4 canónico, confirm:true}. El browser pide
  confirmación explícita; cancelar no envía POST. Backend reutiliza
  `McpSecurity.disconnect` y el caso irreversible existente: exact
  owner/grantId linealizable + CAS majority, incluso si la iglesia previa
  o identidad inactiva impiden uso. 204 idempotente solo tras confirmación
  durable; 404 genérico ajeno/ausente, 401 sesión inválida, 400 inputs
  incorrectos, 503 infraestructura. No se revoca por client/tupla, no revive
  generación anterior, no afecta una nueva autorización ni otro usuario.
  Error incierto no reintenta automáticamente; recargar para verificar.
- HTML server-rendered responsive pt-BR/es/en, mismo diseño, CSP nonce,
  no-store/no-referrer, frame deny, JS vanilla sin assets externos ni
  fetch cross-origin. Logs del boundary solo endpoint/status/correlativo
  ya existentes. No se alteran RBAC, scopes o flujo de emisión.

## Índice y evidencia

`ensureMcpGrantIndexes` provisiona el índice aditivo
`idx_mcp_grant_owner_active_cursor` {userId:1,status:1,grantId:1} con
write concern ya existente, antes de aceptar requests; mismo gate DDL
startup, sin eliminación ni modificación de documentos. Explain MongoDB
7.0.26 en replica set aislado, 4.000 grants sintéticos (200 de un owner),
limit 21: antes SORT/FETCH/IXSCAN índice live-binding 200 keys/docs; con
índice nuevo LIMIT/FETCH/IXSCAN 21 keys/docs, 21 retornados. Reduce consulta
y sort por todas las conexiones del titular; costo de almacenamiento y
mantenimiento aditivo en escrituras de grants, no cambia CAS. GET no
inicializa índices ni escribe, inclusive sesión vencida.

## Ejecución local segura

Como en `docs/mcp-interaction-pages.md`, Mongo replica set real desechable,
Bun 1.5.0, Better Auth 1.7.32, SDK 2.6.0, Chrome Headless Shell 153 vía
Puppeteer. No apuntar a prod. Configurar MONGO_TEST_URI local y
MCP_BROWSER_TEST=1, ejecutar:

```sh
MONGO_TEST_URI='mongodb://127.0.0.1:38153/gloria_synthetic?replicaSet=gloria-dev052&serverSelectionTimeoutMS=5000' \
MCP_BROWSER_TEST=1 bun test test/SecuritySystem/infrastructure/McpInteractionPages.integration.spec.ts
```

Fixture real HTTPS local y dos usuarios/iglesias sintéticos, login
standalone y OAuth, revocación, aislamiento, paginación, sesiones expiradas,
corrupt rows y monitor de comandos en preview, callbacks y ambas eras SDK.
El sistema actual no registra traslados intermedios de iglesia de forma
histórica: una generación previa puede ser revocada explícitamente aquí.
Cualquier auto-revocación por cambio de asignación es otra decisión, no
implementada en este ticket. Permanecen gates operacionales de release,
edge TLS/rate distribuido, hosts reales y provenance financiera.
