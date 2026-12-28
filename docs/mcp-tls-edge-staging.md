# DEV05.3 · Staging local, edge TLS real

**Candidato local reproducible, no despliegue.** No se monta bootstrap, no se
cambian workflows, dependencias de aplicación, proxy/infra de producción,
datos reales ni política de autorización. Se prueba la composición existente
`McpHttpBoundary` y el catálogo de seis herramientas reales, según
[runbook DEV04](mcp-read-candidate-runbook.md) y
[UI DEV05.2](mcp-connections-management.md). Únicamente Mongo replica set
desechable, listeners Bun/Nginx loopback, CA/leaf temporales, puertos locales.
No exponer interfaces públicas.

## Preparación rootless

Bun 1.5.0 y dependencias fijadas (`bun install --frozen-lockfile`), MongoDB
Community 7.0.26 local, OpenSSL, `certutil` (NSS), Chrome Headless Shell de
Puppeteer 25.11.0, Nginx con SSL. Si Nginx no está instalado, se verificó
en Debian 13 amd64 la extracción rootless del paquete oficial Debian
`nginx_1.26.3-3+deb13u12_amd64.deb` (nginx/1.26.3, OpenSSL 3.5.10, TLS SNI),
sin instalar servicio o paquetes globales. [Paquete Debian y checksum](https://packages.debian.org/trixie/amd64/nginx/download).

```sh
# Directorio de trabajo desechable; no modificar /etc ni iniciar servicios.
mkdir -p ./local-nginx
curl -fL 'https://security.debian.org/debian-security/pool/updates/main/n/nginx/nginx_1.26.3-3+deb13u12_amd64.deb' -o ./local-nginx/nginx.deb
printf '%s\n' 'd35f63f6c1ab7fc6a5f0cae08fa9b3af00820d46cfb6f1ca7cc6b6e8c2d85695  ./local-nginx/nginx.deb' | sha256sum -c -
dpkg-deb -x ./local-nginx/nginx.deb ./local-nginx/root
ldd ./local-nginx/root/usr/sbin/nginx
./local-nginx/root/usr/sbin/nginx -V
export MCP_NGINX_BIN="$PWD/local-nginx/root/usr/sbin/nginx"
```

Si la versión de seguridad oficial rotó, verificar la versión y checksum
vigentes en Debian antes de reemplazarla; no desactivar la verificación. Con
binario local ya instalado especificar su path en MCP_NGINX_BIN (no se
descargan binarios automáticamente en tests).

Crear replica set **sintético local** siguiendo runbook, y seleccionar un
puerto TLS libre en loopback (38443 en el ejemplo):

```sh
export MONGO_TEST_URI='mongodb://127.0.0.1:38156/gloria_synthetic?replicaSet=gloria-dev053&serverSelectionTimeoutMS=5000'
export MCP_EDGE_TLS_TEST=1
export MCP_EDGE_PORT=38443
# Catálogo real seis tools ambas eras, negativos edge y SSE/cancelación.
bun test test/SecuritySystem/infrastructure/McpHttpBoundary.integration.spec.ts -t 'exercises the real six-tool catalog|enforces a real TLS edge|preserves streaming progress'
# OAuth browser real, login/consent/management, preview y revocación.
MCP_BROWSER_TEST=1 bun test test/SecuritySystem/infrastructure/McpInteractionPages.integration.spec.ts
```

El flag es exclusivamente del harness de test, no feature flag productiva.
El primer test usa el adapter real ChurchBankingWebhookBunAdapter de
Bun Platform Kit 1.3.0 en HTTP loopback, puerto efímero. El test browser
reutiliza servidor nativo Bun, callback HTTPS loopback separado con
`host.localhost` y catálogo real. Nginx es un proceso independiente: config
validada con `nginx -t`, arranque/ready por HTTPS con CA confiable, cierre
del proceso y borrado de material temporal/namespace sintético al terminar.
Los tests sin flag conservan el flujo anterior (simulación de edge en
adapter o TLS directo de fixture); no constituyen la evidencia TLS de este
ticket.

## Frontera edge candidata

Config `test/SecuritySystem/infrastructure/fixtures/mcp-edge.nginx.conf`
y harness `McpTlsEdge.ts`. Dos workers comparten zonas de memoria en **un
único master** Nginx; TLS 1.2/1.3 y conexión HTTP/1.1 al upstream. Genera CA
local ficticia y leaf de un día, SAN IP 127.0.0.1 y host.localhost, verifica
cadena con OpenSSL. Bun fetch usa `tls.ca` únicamente en el fixture,
Chromium usa NSS database temporal con CA importada, validación de
certificados habilitada. Sin -k, SPKI bypass ni acceptInsecureCerts en las
pruebas edge. Sin CA un cliente rechaza el certificado. No se modifica
trust store global ni se usa un host externo.

- Solo rutas exactas de resource, issuer authorize/login/consent/token,
  login/consent UI, connections/login/disconnect y metadata AS/PRM.
  Clasifica path raw antes de normalizar; aliases percent encoding, paths
  ajenos y SDK no publicado retornan 404 en edge sin fallback ERP.
- Host original exacto incluido puerto antes de sobrescribir al upstream.
  No confía Forwarded/XFF/XFP/X-Real-IP externos; `proxy_pass_request_headers
  off`, headers MCP/OAuth/UI requeridos explícitos, Host fijo,
  X-Forwarded-Proto https derivado del listener TLS. Content-Encoding
  no vacío declarado se conserva para que la frontera rechace codificación
  distinta de identity antes del cuerpo; no transformar un login con gzip
  declarado en login válido sin codificación. Pruebas raw TLS rechazan
  Content-Encoding identity+gzip y Authorization/Origin duplicados; el
  login identity legítimo conserva su contrato. Con Nginx estándar una
  variable de header explícitamente vacío equivale a ausente para
  `proxy_set_header`: verificado Content-Encoding vacío nativo presente
  (`""`) llega ausente por el proxy. No hay descompresión ni cambio de
  contenido/autoridad; no se afirma equivalencia de sintaxis vacío/ausente.
  Origin vacío sigue rechazado en POST UI por Origin obligatorio antes
  del body, sin mutar sesión/ERP. Si el edge externo exige distinción
  exacta vacío/ausente, validarla con su parser antes del release. Origin externo se
  preserva exacto si permitido (o ausente), jamás se reemplaza por trusted;
  Bun conserva obligatoriedad CSRF de UI antes del body. Cookie solo
  donde la frontera existente permite; token programático no cookie.
- 16 KiB cuerpo OAuth/UI, 64 KiB MCP, buffers header finitos; client header
  y body timeout 5 s, connect/send upstream 5 s, read/send 35 s idle;
  Bun conserva deadline absoluto inbound 5 s y signal/idle 30 s.
  `client_body_timeout` limita tiempo entre lecturas sucesivas, no tiempo
  total del cuerpo. Prueba TLS real con header y body incompletos verifica
  408/cierre entre 4 y 8 segundos sin ejecución de herramienta; no
  pretende distinguir quién cierra primero cuando ambos límites son 5 s.
  Cache/buffering de respuesta
  y request buffering desactivados, proxy_redirect off, no ignore abort;
  se comprueba progreso SSE antes de terminar, ocho streams simultáneos,
  429 por noveno request y liberación de cupo por cancelación real.
  El límite agregado 128 está configurado, no saturado en esta prueba.
- Zonas `limit_req` por `$binary_remote_addr` real, no XFF; 10/min login
  OAuth y standalone **compartidos**, MCP 120/min, authorize/consent/
  disconnect 20 independientes, páginas/token 30 independientes,
  metadata 60. Burst igual a cuota menos uno, nodelay; semántica leaky
  bucket Nginx (no idéntica a fixed window Bun). 8 requests concurrentes por
  peer y 128 agregadas por server, zonas `limit_conn` compartidas entre
  workers. Edge 429/413 sanitizados; Bun conserva sus propios límites y
  autoridad. Distinto peer local puede pasar edge pero compartir cuota del
  upstream (peer proxy), no asumir identidad de red final.
- Access log solo ruta categorizada, método categorizado, status, duración,
  PID worker y estados limit_req/limit_conn (sin raw URI/args, cookies,
  authorization, body, origin o IP). Error log crit evita diagnósticos
  habituales de rate/size que incluyen URI; candidato no registra
  request diagnostics. Antes de producción aprobar retención y logging
  sanitizado apropiado, no habilitar logs raw SDK/proxy.

Referencias oficiales de Nginx: [proxy module](https://nginx.org/en/docs/http/ngx_http_proxy_module.html),
[limit_req](https://nginx.org/en/docs/http/ngx_http_limit_req_module.html),
[limit_conn](https://nginx.org/en/docs/http/ngx_http_limit_conn_module.html).

## Gates externos aún no demostrados

Bun upstream solo en 127.0.0.1. HTTP directo sin XFP falla y cualquier
cliente al puerto TLS sin TLS falla; sin embargo otro proceso con acceso al
loopback de confianza que forje Host/XFP puede ser aceptado por la frontera
existente, por diseño. **Aislar upstream a procesos/namespace/proxy
confiable antes de tráfico público**; no confundir escuchar loopback con
autenticar al proxy. Probar edge real externo, certificados/renovación,
listen y firewall efectivos, configuración de Host/forwarding, límites,
observabilidad y operaciones en infraestructura autorizada antes de publicar.

La zona Nginx comparte cuota entre workers del mismo master; no entre
Nginx masters, máquinas, regiones ni servicios. No se demuestra enforcement
distribuido multi-instancia, failover Mongo multi-node, capacidad global ni
autenticación/registro de ChatGPT/Claude/otros hosts reales. Necesario límite
distribuido/edge autorizado y política de balance/capacidad antes de
despliegue multi-host; coordinar release y provenance financiera.

La prueba posterior [DEV05.4-A](mcp-codex-host-local.md) verifica un host
Codex CLI/app-server real en este mismo edge local, sin modelo ni cuenta;
no sustituye los gates externos anteriores.
