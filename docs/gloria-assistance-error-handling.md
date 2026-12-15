# Gloria Assistance: errores, estado y recuperación de notificaciones

## Separación de responsabilidades

La extracción y la entrega de Telegram son colas distintas. El estado durable de
Redis conserva tres decisiones independientes:

- `generationStatus`: `COMPLETED`, `RETRYABLE` o `TERMINAL`. Solo
  `RETRYABLE` permite volver a llamar a Assistance.
- `retryable`: evidencia literal del envelope de error del proveedor. No es la
  decisión de ejecución y no se usa por sí sola para reiniciar la extracción.
- `notification.status`: `PENDING`, `DELIVERING`, `DELIVERED` o `SUPPRESSED`.
  `DELIVERED` solo se escribe después de que Telegram confirme la llamada.

Los fallos definitivos se escriben como `TERMINAL` antes de intentar notificar.
Un fallo recuperable que consume el último intento también se escribe como
`TERMINAL`; una ejecución posterior recupera únicamente la notificación y no
vuelve a invocar Assistance. Un `SUCCESS` nunca se reemplaza por un `FAILURE`
por un problema de Telegram.

## Entrega recuperable

El envelope v4 persiste el mensaje, destinatario, acción, locale, tipo de
entrega, identificadores de iglesia/usuario y `sessionId`/`correlationId`
junto con el resultado o fallo. Un resultado que requiere clasificación manual
usa `MANUAL_CONCEPT_PROMPT`; su recuperación carga la operación pendiente y
reconstruye el teclado, no envía solamente el resumen.
`TelegramAssistanceNotificationJob` reintenta el envío con tres intentos y
backoff exponencial. La misma cola tiene un scheduler cada minuto que escanea
los estados v4 `PENDING` y los `DELIVERING` cuyo lease expiró, y vuelve a
encolar la entrega. Solo recupera fallos de generación `TERMINAL`; un estado
`RETRYABLE` permanece reservado para la siguiente extracción. Si el job fallido
quedó retenido en BullMQ, se retira antes de reencolarlo con el mismo ID
`telegram-notification-<sessionId>`.

Antes de entregar una notificación diferida se vuelven a comprobar el usuario,
la vinculación de Telegram, la iglesia y el permiso de la acción. Si el permiso
fue revocado, el estado pasa a `SUPPRESSED` y no se llama a Telegram.

La semántica es de recuperación al menos una vez, no de entrega exactamente una
vez. Si Telegram acepta el mensaje pero se pierde la respuesta antes de marcar
`DELIVERED`, el worker puede volver a enviarlo después del lease y el usuario
podría recibir un duplicado. No se afirma exactamente una vez mientras Telegram
no ofrezca una confirmación idempotente verificable.

## Migración de estados existentes

El runtime v4 no contiene un fallback v3 ni un parser legado. Antes de desplegar
este contrato se deben pausar los workers de Assistance y notificaciones y
ejecutar, una sola vez o de forma repetida si fuera necesario:

```text
bun run migrate:telegram-assistance-state
```

El comando escanea y retira de forma idempotente las claves
`telegram:assistance:state:v3:*`. El envelope v3 no contiene destinatario,
locale, acción ni catálogo histórico suficientes para reconstruir de manera
segura una notificación v4. Los jobs BullMQ conservan sus IDs; los que sigan
disponibles regeneran el estado v4 al ejecutarse. Los estados v3 sin job
asociado se retiran al no poder garantizar una entrega correcta con datos
incompletos.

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
