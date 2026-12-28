# DEV05.4-A · Host Codex real, candidato local

Prueba opt-in del binario **codex-cli 0.172.0-alpha.2**, no un simulador de
host ni un modelo. Se reutiliza la composición de seis herramientas reales,
Mongo replica set sintético, Bun Platform Kit y edge Nginx TLS de
[DEV05.3](mcp-tls-edge-staging.md). No se modifica source, bootstrap,
dependencias, workflows, registro productivo ni despliegue.

## Reproducir

Preparar MongoDB 7.0.26 desechable, Bun 1.5.0, Nginx 1.26.3, OpenSSL,
certutil y Chromium Headless Shell según los [runbooks](mcp-read-candidate-runbook.md)
y [edge TLS](mcp-tls-edge-staging.md). Instalar dependencias fijadas con
`bun install --frozen-lockfile`. No utilizar un URI real. Con binario Codex
local de versión indicada, verificar `codex --version`, configurar únicamente
su ruta de ejecución (no credenciales), y ejecutar:

```sh
export MONGO_TEST_URI='mongodb://127.0.0.1:38158/gloria_synthetic?replicaSet=gloria-dev054&serverSelectionTimeoutMS=5000'
export MCP_NGINX_BIN="$PWD/local-nginx/root/usr/sbin/nginx"
export MCP_EDGE_TLS_TEST=1
export MCP_EDGE_PORT=38443
export MCP_CODEX_HOST_TEST=1
export MCP_CODEX_BIN=/opt/codex/bin/codex
bun test test/SecuritySystem/infrastructure/McpHttpBoundary.integration.spec.ts -t 'runs real isolated Codex'
```

Usar puertos libres de loopback; el callback utiliza otro puerto libre y
se preregistra por operador como **native/public**, URI exacta
`http://127.0.0.1:<puerto>/callback`, sin wildcard ni secreto. HTTPS del
resource y AS se valida con CA temporal (SSL_CERT_FILE de Codex, NSS
aislado de Chromium); no desactivar validación TLS.

El fixture crea y elimina HOME/CODEX_HOME/XDG/TMP aislados, almacena
credenciales OAuth en archivo de esa carpeta, no hereda variables de
credenciales, no lee config/sesiones del usuario. Configura proxies de
rechazo locales 503 para destinos no-loopback, sin tunelarlos, y tanto
provider de modelo como ChatGPT apuntan a un endpoint local inerte que
también rechaza. Desactiva plugins/remote_plugin/plugin_sharing,
api_key_model_discovery y skill_mcp_dependency_install mediante flags
reconocidas por esta versión. El provider local no exige autenticación y
no soporta WebSockets (evita prewarm). Se exige cero requests al trap
durante prueba exitosa; no se ofrece ninguna respuesta de modelo, no se
usa cuenta, ni se inicia turn ni inferencia. El test controla procesos y
elimina material temporal/credenciales y DB sintéticas. Esto no promete
aislamiento de red a nivel OS para un binario arbitrario.

### Configuración OAuth crítica de Codex

Config creada por fixture en TOML desechable, usando campos oficiales
([referencia Codex](https://developers.openai.com/codex/config-reference)).
Ejemplo esquemático sin credenciales reales:

```toml
mcp_oauth_credentials_store = "file"

[mcp_servers.gloria]
url = "https://127.0.0.1:38443/mcp"

[mcp_servers.gloria.oauth]
client_id = "<client ID preregistrado por operador>"
callback_port = 38388
callback_url = "http://127.0.0.1:38388/callback"
```

**No** añadir `oauth_resource` como override en esta versión si el resource
ya se descubre por metadata Protected Resource. Prueba real: con override,
Codex genera dos parámetros `resource` idénticos y la frontera responde
400 `invalid_request` antes de provisionar grants. Sin override, Codex
descubre PRM/AS y genera exactamente un resource correcto. No se corrige
URL ni se relaja la validación servidor. Los scopes se piden explícitamente
con `codex mcp login --no-browser --scopes <lista>`, incluyendo los seis
scopes de lectura y offline_access.

El test captura la URL emitida por CLI sin imprimirla, valida client_id,
resource, redirect exacto, PKCE S256 y scopes. Chromium real navega por
login/consent HTTPS, selecciona todos los scopes explícitamente (ninguno
preseleccionado), observa navegación al callback native exacto con
state/iss/code y entrega **esa URL de callback** al stdin del CLI, como
permite `--no-browser`. Codex realiza la propia operación token exchange;
el harness no intercambia el código ni escribe credenciales directamente.

## Evidencia del host

El proceso `codex app-server --strict-config --stdio`, configurado con el
mismo HOME aislado, recibe JSON-RPC por stdin. `initialize` y
`mcpServerStatus/list` devuelven un servidor gloria con OAuth y las seis
herramientas exactas, metadata read-only, esquemas estrictos. El hilo
efímero creado por `thread/start` usa `environments: []` (sin entorno de
ejecución de turn), approval never y sandbox read-only: no hay turn ni API
de modelo. El modo por defecto con entorno local en este cloud encontró
un error de sandbox de socket de app-server (directorio user-owned 0700);
no se desactivó sandbox ni se cambió la política. La variante sin entorno
de ejecución es un contrato del protocolo generado por el binario
(`codex app-server generate-ts --experimental`), no un bypass.

`mcpServer/tool/call` ejecuta cada herramienta real en ese hilo: contexto,
saldos, resumen mensual, registros, agenda y flujo de caja. Valida
resultados sintéticos y que no contienen datos/identificadores privados.
Monitor ERP de la ventana de calls: lecturas de fuentes reales, índices
existentes provistos perezosamente por la infraestructura, sin writes de
negocio (login lastLogin y lifecycle OAuth quedan fuera de esa ventana).
Se revoca generación exacta y se comprueba rechazo de una posterior
llamada real de Codex con el mismo hilo; grant de control de otro
cliente sigue autorizado. No se emiten secretos, queries firmadas, códigos,
tokens, cookies ni credenciales en log del fixture.

Esta evidencia es **Codex CLI/app-server local real**, no prueba de chat
en lenguaje natural, de ejecución de un modelo, de configuración del
Codex personal del usuario, ni de acceso a un host externo. SDK legacy y
moderno ya fueron verificados por DEV04/05.3; no se atribuye a Codex una
versión negociada que no se haya observado. ChatGPT, Claude y Meta
requieren staging HTTPS externo autorizado, preregistro y prueba por
host real. No afirmar esa compatibilidad ni habilitar infraestructura
pública por esta prueba.
