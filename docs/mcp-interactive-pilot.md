# Piloto interactivo local · Gloria Finance + Codex

**Solo datos sintéticos.** No usa el servidor ERP de producción, cuentas
reales, ni la configuración personal de Codex. No ejecuta migraciones,
colas ni inferencia. El runner crea una iglesia y un pastor demo, una
caja R$ con saldo inicial 0, un concepto de ingreso, el mes UTC vigente
abierto y un culto próximo. Todo se elimina al terminar. La primera
confirmación de R$ 25,50 debe producir un único registro y saldo R$ 25,50;
la cancelación de un segundo borrador no modifica el saldo.

## Arranque

Checkout separado de la rama de integración, Bun 1.5.0, MongoDB Community
7.0.26, Nginx 1.26.3, OpenSSL (con `req -addext`), NSS `certutil` y
Codex CLI 0.172.0-alpha.2 en PATH. En macOS, si se usan binarios Homebrew,
agregar a PATH los directorios `bin` de OpenSSL 3 y NSS, y el de Nginx;
no arrancar servicios globales. Comprobar `bun --version`, `mongod --version`,
`nginx -v`, `codex --version`, `openssl version` y `command -v certutil`.
Si ya tienes los paquetes Homebrew pero `command -v nginx` o
`command -v certutil` no los encuentra, ajusta solo el PATH de la terminal:

```sh
export PATH="$(brew --prefix nginx)/bin:$(brew --prefix openssl@3)/bin:$(brew --prefix nss)/bin:$PATH"
command -v nginx openssl certutil
```

También puedes especificar la ruta absoluta de Nginx al ejecutar el piloto
(por ejemplo añadiendo `MCP_NGINX_BIN="$(command -v nginx)"` al comando
`env -i`). No hay instalación automática ni arranque de servicios Homebrew.

No instalar estas versiones sobre servicios ERP activos. El runner usa
puertos efímeros loopback y su propio replica set de un miembro.

```sh
bun install --frozen-lockfile
env -i PATH="$PATH" HOME="$HOME" NODE_ENV=test CACHE_DRIVER=memory \
  BUCKET_FILES=synthetic-mcp-pilot CLOUD_PROVIDER=gcp \
  MCP_CODEX_BIN="$(command -v codex)" \
  bun --no-env-file test/SecuritySystem/infrastructure/fixtures/McpInteractivePilot.ts
```

No omitir `env -i` ni `--no-env-file`: excluyen variables de credenciales
y archivos .env. No pasar MONGO_URI/MONGO_TEST_URI ni modificar app.ts para
habilitar MCP. El fixture reutiliza McpTlsEdge, localCodex y el catálogo
real. Se requiere configuración Redis local inerte para importar las
definiciones existentes, pero no se inicializan workers ni Redis.
El proceso Codex tiene HOME/CODEX_HOME propios y provider de modelo inerte;
no se usa una cuenta, no se ejecuta turn ni se hace inferencia. La prueba
de host bloquea proxies no-loopback; no equivale a sandbox de red del OS.

## Login y consentimiento

1. El terminal muestra una CA temporal propia, usuario de demostración y
   contraseña aleatoria. Usa un perfil de navegador separado; importa esa
   CA únicamente como autoridad local del navegador de prueba. En macOS
   con Chrome/Safari, confianza SSL puede requerir importarla manualmente
   en el llavero login (Acceso a Llaveros), identificarla por el archivo
   generado y retirar exactamente ese certificado al terminar; en Firefox
   se puede importar en Autoridades del perfil de prueba. No desactives
   verificación TLS, no aceptes excepción de certificado inválido ni
   instales una CA ajena. El certificado dura un día. El CLI recibe la
   CA automáticamente, no modifica la confianza del sistema.
2. Pulsa Enter. Abre la URL de OAuth que muestra el terminal local, inicia
   sesión y elige permisos explícitamente (para las nueve tools, todos los
   scopes de negocio; offline_access es renovación, no una capacidad).
3. Copia de la barra del navegador la URL final
   `http://127.0.0.1:<puerto>/callback?...` y pégala en el terminal del
   piloto. Puede aparecer conexión rechazada porque Codex está en modo
   oficial `--no-browser`; Codex intercambia el código por su cuenta.
   No compartas URL, contraseña, callback ni credenciales del piloto.
   Usa el mismo navegador para confirmar/cancelar.

## Probar la operación

El prompt `gloria>` hace RPC reales a Codex app-server, no simula tools.
Se admite:

| Comando | Acción |
|---|---|
| `list` | inventario autorizado por OAuth/RBAC |
| `read` | seis lecturas reales: iglesia, saldos, resumen, registros, agenda y flujo de caja |
| `options` | lista de cuentas CASH y conceptos INCOME activos |
| `prepare` | prepara un ingreso R$ 25,50, hoy, sin contabilizar |
| `status` | consulta el último operationId y eventual recibo |
| `call <tool> <JSON>` | llama una tool con argumentos explícitos |
| `quit` | cierra el piloto |

Primero `read` y `options`. Luego `prepare`, `status` (PENDING),
abre la confirmationUrl entregada, revisa el resumen y pulsa **Confirmar
ingreso**. Ahora `status` debe retornar CONFIRMED y receipt, y `read`
mostrar el ingreso y saldo. Repite `prepare`, abre el nuevo enlace,
pulsa **Cancelar borrador**, y `status` muestra CANCELLED sin recibo.
Los resultados no contienen tokens. La sesión permite ver también
`/connections` y desconectar el grant: después de revocar, el acceso
MCP se deniega. No hay una tool que pueda confirmar por el usuario.

Ejemplo de llamada individual (usa fechas de hoy UTC correspondientes
a tu sesión y los IDs devueltos por options):

```text
call get_account_balances {}
call prepare_income {"availabilityAccountId":"pilot-cash","financialConceptId":"pilot-income","symbol":"R$","amount":10,"date":"YYYY-MM-DD"}
call get_income_operation_status {"operationId":"<UUID del borrador>"}
```

El borrador vence a los 15 min. Si se pierde respuesta, consulta el mismo
operationId; no asumas que un PENDING se contabilizó ni repitas confirmación
como una operación nueva. El piloto no usa un modelo ni chat de lenguaje
natural: invoca el host Codex local real mediante su app-server experimental,
con OAuth, list y call. No instala integración en el Codex personal del
operador. ChatGPT/Claude/Meta siguen pendientes de staging HTTPS externo
autorizado; no se exponen listeners públicos.

## Limpieza

`quit` o Ctrl-C cierra el hilo Codex, su archivo de credenciales aislado,
edge TLS, boundary, pools Mongo y mongod propios; elimina los directorios
temporales y datos sintéticos. Cierra el perfil de navegador y retira la
CA temporal importada manualmente de ese perfil/llavero. La CA no se instala
ni se retira automáticamente del sistema. No uses kill -9 salvo bloqueo:
si el proceso termina abruptamente, detén únicamente los procesos piloto
identificados y elimina sus directorios temporales `gloria-mcp-pilot-*`,
`gloria-mcp-edge-*` y `gloria-codex-host-*` específicos de esa ejecución.
No elimines datos de otros servicios.

El piloto es opt-in y no cambia bootstrap ni workflows. La constante
APP_DIR se comparte desde un módulo del mismo directorio que app.ts,
evitando ejecutar bootstrap transitivamente al importar adaptadores de
plantillas; los paths de correo y PDF conservan su origen.

## Validación del mismo runner

Ejecutado en Linux cloud con los binarios indicados (Chromium Headless
Shell 153.0.8010.36; CA sintética en NSS aislado, sin desactivar verificación).
El harness externo controló la terminal del **mismo runner** y un navegador
real; no hubo mocks, preload de Bun test, provider/modelo ni solicitudes
al trap. Login OAuth nativo/PKCE, ocho scopes solicitados explícitamente,
inventario de las nueve tools, seis lecturas, catálogo, prepare/status
PENDING, confirmación real y recibo CONFIRMED, segunda preparación y
cancelación sin recibo. Después: saldo R$ 25,50 y exactamente un registro
financiero. `quit` exit 0, CA y dbpath temporales eliminados. Cambiar el
listado de permisos exige volver a conectar; `list` muestra el inventario
observado al inicio de la sesión, cada llamada sigue autorizándose
en el servidor. No se probó físicamente macOS; los pasos de confianza
de certificado son explícitos para que el operador los ejecute y retire.
