# DEV05.1 · Páginas de login y consentimiento OAuth

Esta capa se integra exclusivamente en `McpHttpBoundary`, sin montar bootstrap
ni activar una ruta en el ERP productivo. Usa `McpSecurity` y el proveedor real
Better Auth 1.7.32, sin otra autenticación ni almacenamiento de contraseñas.

## Interacción same-origin

- `oauth.loginPage` y `oauth.consentPage` deben ser URLs HTTPS canónicas de
  origen idéntico al issuer/resource, con paths distintos y no colisionar con
  `/`, `/mcp`, el prefijo del issuer o `/.well-known`. Ejemplo sintético:
  issuer `https://gloria.example.test/oauth`, resource `/mcp`, páginas
  `/login` y `/consent`. No se agregan aliases ni rutas de servicio público.
- GET de página valida la firma y expiración del query OAuth según SDK, los
  parámetros exactos del intento persistido, el host preregistrado y el
  estado STARTED (login), o BOUND con sesión, identidad, iglesia y grant
  PENDING exactos (consentimiento). No crea generaciones ni toma claims.
  El nombre del host proviene de su registro, el de la iglesia de su caso de
  uso real; nunca de argumentos del navegador. Ambos se escapan como texto.
- `gloriaPreviewSession` es un endpoint interno invocado solo mediante la API
  Better Auth del servidor; el handler HTTP no lo expone. Usa
  `getSignedCookie` y `internalAdapter.findSession`, verifica vencimiento y
  devuelve únicamente IDs para la validación interna. No usa `getSession`
  porque incluso `disableRefresh` puede borrar una sesión expirada; preview
  no refresca, crea ni elimina cookies o sesiones. El bind confirma el
  grant PENDING persistido antes de entregar URL de consentimiento. Si falla
  la comprobación post-bind, intenta cancelar exclusivamente ese intento y
  grant. Si también falla la cancelación, no entrega URL/código ni afirma
  revocación: el PENDING puede permanecer hasta la limpieza de expiración
  ya existente.
  En `McpSecurity.open`, una vez validado el cliente/política Mongo y antes
  de aceptar traffic, se inicializan explícitamente los índices existentes
  de usuarios, iglesias, grants e intentos mediante `ensureIndexesOnce` de
  Criteria 2.3.0, seguido de otra verificación del cliente. El SDK provisiona
  sus propios índices aislados. El arranque necesita permisos DDL ya
  exigidos por esos repositorios; error aborta apertura. No se hacen queries
  dummy ni se añade API de dominio. Esto evita que un intento BOUND anterior
  a un arranque desencadene DDL durante su primer GET.
- HTML ligero server-rendered, sin framework adicional ni assets externos.
  Locales pt-BR/es/en negociados de `Accept-Language`; fallback pt-BR.
  Tokens del Gloria Design System (`gloria_finance_front`, main
  `ec10ec1e81d15391b2227106cc2e09bff0976e3a`, `docs/design-system.md`,
  `src/index.css`): primario #462371/#321856, canvas/surface claros/oscuros,
  bordes slate y radios 12/16; Poppins si disponible localmente, fuentes de
  sistema de fallback. Labels explícitos, foco, status accesible, formularios
  deshabilitados sin JS. Sin dependencia de la SPA ni cambios frontend.
- Antes de ingresar, cancelar equivale a cerrar la página: STARTED vence sin
  crear grant. Después, ningún scope está marcado. Aceptar exige seleccionar
  al menos un scope de negocio, subset del firmado. `offline_access` explica
  renovación y no concede herramientas. Denegar envía el conjunto original
  explícito, cancela la generación exacta y no entrega código. El POST
  requiere siempre `scope` explícito, sin fallback/alias; el contrato aún no
  está publicado. RBAC actual sigue limitando cada herramienta.
- POST JSON same-origin con `Accept: application/json`, `redirect: "error"`.
  El frontend no sigue una redirección de fetch al host: únicamente navega
  top-level a la respuesta `{redirect:true,url}` del backend ya validada por
  `interactionRedirect`/`callbackRedirect` (código o `access_denied`, estado,
  issuer y callback registrados exactos). El preregistro aplica la política
  oficial `adminCreateOAuthClient` 1.7.32: `RedirectUriSyntaxSchema` rechaza
  javascript/data/vbscript; `validateClientRedirectUri` exige HTTPS para web
  y, para native, HTTPS no loopback, HTTP loopback exacto o esquema privado
  válido. `isNativePrivateUseRedirectUri` rechaza esquemas reservados como
  file/blob. Dado que la comparación runtime del SDK contra redirects
  persistidos permite transportes no HTTP de forma más general, Gloria
  aplica esos dos helpers oficiales también en `isMcpRedirectUri` (hostRequest
  y callbackRedirect) más HTTPS o HTTP loopback exacto. El paquete core ya
  resuelto en lockfile se declara directo en la misma versión 1.7.32 para usar
  su export público, sin incorporar otra implementación. Prueba real rechaza
  javascript/data/file/blob tanto web como native sin persistir cliente/link,
  aun si se corrompe la lista de callbacks en Mongo (sin crear intento ni
  liberar callback); conserva HTTP loopback native junto con callbacks HTTPS
  y esquemas privados probados por la suite OAuth.
  Fallo inesperado no reintenta una
  operación potencialmente comprometida. Login 401 permite corregir las
  credenciales; se limpia la contraseña del formulario al enviar.
- Antes del body/mutación se aplica Host/HTTPS/Origin/CSRF del boundary.
  CSP nonce por documento (`default-src 'none'`, `script-src`/`style-src`
  nonce, `connect-src 'self'`, `base-uri 'none'`, `frame-ancestors 'none'`,
  `form-action 'none'`), no-store, no-referrer, nosniff y XFO DENY. No se
  envían query OAuth, cookies, credenciales, IDs de grant, tokens o estado
  interno como datos HTML/auditoría. El JS lee el query firmado de la URL
  actual solo para el POST same-origin. No scripts, píxeles o fuentes remotas.

## Verificación segura local

Siguiendo `docs/mcp-read-candidate-runbook.md`, preparar únicamente un
replica set Mongo local desechable; **nunca** una URI/credencial real. Instalar
las dependencias del lockfile (`bun install --frozen-lockfile`), OpenSSL y la
versión Chrome Headless Shell requerida por Puppeteer 25.11.0. Ejecutar:

```sh
MONGO_TEST_URI='mongodb://127.0.0.1:38151/gloria_synthetic?replicaSet=gloria-dev051&serverSelectionTimeoutMS=5000' \
MCP_BROWSER_TEST=1 bun test test/SecuritySystem/infrastructure/McpInteractionPages.integration.spec.ts
```

El fixture crea DBs únicas sintéticas, dos iglesias/usuarios y catálogo real;
crea y elimina un certificado OpenSSL de un día con SAN 127.0.0.1 y
`host.localhost`. Listener Bun HTTPS en loopback con puertos efímeros. Better
Auth v1.7.32 no permite redirect web HTTPS a una IP loopback o hostname
`localhost` literal; se registra el hostname reservado `host.localhost`,
mapeado solo en Chromium a 127.0.0.1. No DNS externo, host real, servicio
público, excepción de TLS productiva ni cambio a las reglas del SDK.
Chrome Headless Shell 153.0.8010.36 vía CDP pipe (el Chrome completo necesita
socket de perfil no disponible en entorno aislado); `acceptInsecureCerts`
solo para este fixture. Solicitudes del navegador restringidas a ambos
orígenes locales. Se verifica callback de aprobación y denegación como
navegación de documento, no fetch cross-origin, intercambio real PKCE y
list/call del SDK 2.6.0 en 2025-11-25 y 2026-07-28. La prueba de preview
observa comandos de los pools reales ERP/provider: cero escrituras o DDL en
GET, incluso cuando sesión expirada permanece en almacenamiento. Se reinicia
la frontera/provider conservando el intento BOUND y se resetea solamente el
registry de índices Criteria en el fixture (simulación de cold process): se
observa el DDL separado de los cuatro repos al abrir y ningún DDL al leer.
Una falla de inicialización inyectada bloquea el arranque. Demás
OAuth/login/consent sí realizan sus mutaciones autorizadas fuera de preview.

Quedan gates operacionales DEV05: autorizar/desconectar por flujo ERP y
revocación irreversible, registro real de hosts y pruebas de clientes
externos, borde TLS/rate distribuido, validación release/migraciones y
provenance de moneda. Este PR no prueba ChatGPT/Claude/otros hosts ni
habilita/despliega un endpoint productivo.
