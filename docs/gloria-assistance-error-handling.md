# Gloria Assistance: errores, estado y notificaciones

## Separación de responsabilidades

La extracción y la entrega de Telegram son colas distintas. Assistance se ejecuta
en `TelegramAssistanceJob`, que conserva en Redis el resultado validado y el
contexto de entrega. `TelegramAssistanceNotificationJob` es el único worker que
envía mensajes y teclados inline.

El envelope v4 conserva únicamente el resultado (`SUCCESS` o `FAILURE`), la
evidencia `retryable` del proveedor para un fallo definitivo, y el estado de
entrega `PENDING`, `DELIVERED` o `SUPPRESSED`. `DELIVERED` solo se escribe
después de que Telegram confirme la llamada.

Los errores recuperables intermedios no se escriben como estados notificables:
se relanzan y BullMQ decide el siguiente intento. Cuando se consume el último
intento, el error se conserva como `FAILURE` definitivo y se encola su
notificación. Un `SUCCESS` nunca se reemplaza por un `FAILURE` por un problema
posterior de notificación.

Si Redis falla al persistir un error definitivo o un resultado exitoso, el job
devuelve un `UnrecoverableError`, conserva los identificadores en el log y
registra que no existe estado durable confirmado. BullMQ no vuelve a invocar
Assistance por ese fallo; ante una caída completa de Redis no se puede garantizar
la recuperación.

## Entrega recuperable

El envelope v4 persiste el mensaje, destinatario, acción, locale, tipo de
entrega, identificadores de iglesia/usuario y `sessionId`/`correlationId`
junto con el resultado o fallo. Un resultado que requiere clasificación manual
usa `MANUAL_CONCEPT_PROMPT`; el envelope también conserva el contexto necesario
para crear idempotentemente la operación pendiente si aún no existe. El worker
de notificaciones carga o crea esa operación, valida autorización y vigencia,
reconstruye el teclado y no envía solamente el resumen.

BullMQ reintenta cada notificación con tres intentos y backoff exponencial. Un
fallo deja el estado `PENDING` y el job fallido queda disponible para una
recuperación operativa explícita; no existe un scheduler ni un lease adicional
que escanee Redis o reencole trabajos indefinidamente.

Antes de entregar una notificación diferida se vuelven a comprobar el usuario,
la vinculación de Telegram, la iglesia y el permiso de la acción. Si el permiso
fue revocado, el estado pasa a `SUPPRESSED` y no se llama a Telegram.

La semántica es de recuperación al menos una vez, no de entrega exactamente una
vez. Si Telegram acepta el mensaje pero se pierde la respuesta antes de marcar
`DELIVERED`, BullMQ puede volver a intentarlo y el usuario podría recibir un
duplicado. No se afirma exactamente una vez mientras Telegram no ofrezca una
confirmación idempotente verificable.

## Contrato v4

El runtime utiliza exclusivamente el envelope v4. No contiene fallback, parser
ni adaptador para estados anteriores. La limpieza de estados y trabajos antiguos
de pruebas se realiza fuera del runtime, como una operación independiente y
controlada; este servicio no elimina datos remotos.

El catálogo activo se usa para la autorización y disponibilidad de la
operación; el catálogo enviado originalmente se guarda en v4 y se usa para
validar una clasificación histórica. Desactivar posteriormente un concepto no
convierte una extracción ya exitosa en un fallo técnico.

## Contrato de respuesta

El consumidor conserva el timeout de 210 segundos y no implementa reintentos
internos ni modifica la respuesta del proveedor. Los campos `total`, `tax`,
`quantity`, `price` y el total neto de cada producto usan exactamente:

```text
^-?(0|[1-9][0-9]*)(\.[0-9]+)?$
```

Por tanto acepta enteros, precisión variable y cero decimal; rechaza coma
decimal, ceros iniciales y notación científica. Las respuestas `INCOMPLETE` y
`REVIEW_REQUIRED` pueden contener una compra con cero productos. Las reglas de
clasificación financiera siguen siendo estructurales: `MATCHED` debe tener un
concepto del catálogo enviado, mientras los estados no evaluados no lo tienen.
La validación del envelope no registra compras ni movimientos financieros.

## Trazabilidad

Se conservan `requestId`, `correlationId`, `jobId`, `assistanceRequestId`, el
código original del error y, cuando existe, el HTTP status. Los logs no
incluyen imágenes Base64, tokens ni la respuesta financiera completa.

Esta implementación corresponde a la corrección posterior al PR #169 y se
relaciona con la tarea Todoist `6j9MxJ7GgQJ6qQwp`.

## Simplificación de la implementación

Respecto de la versión anterior del PR #170, se eliminaron el scheduler de
escaneo Redis, el lease `DELIVERING`, los estados `generationStatus` y la ruta
de reintento persistida para errores intermedios. También se eliminó el envío
de teclados desde `TelegramAssistanceJob`: ahora el worker de notificaciones
unifica mensajes y teclados. BullMQ conserva la gestión de intentos y Redis
conserva únicamente el resultado y el contexto necesario para entregarlo.
