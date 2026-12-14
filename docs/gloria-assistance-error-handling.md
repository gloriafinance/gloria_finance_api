# Gloria Assistance: errores y trazabilidad

## Decisiones

- El consumidor espera hasta 210 segundos. El cliente no implementa reintentos
  internos.
- Los envelopes de error de Assistance son la fuente de `retryable`. Un error
  de transporte sin envelope tiene resultado remoto desconocido y no se
  reintenta automáticamente, porque Assistance no garantiza deduplicación por
  `Idempotency-Key`.
- `INVALID_MODEL_RESPONSE`, `AI_PROVIDER_ERROR`, errores de contrato y errores
  de configuración terminan inmediatamente. `AI_PROVIDER_UNAVAILABLE` y
  `AI_PROVIDER_TIMEOUT` se delegan a los tres intentos de BullMQ con backoff
  exponencial.
- La extracción y la entrega de Telegram son colas distintas. El estado
  versionado `telegram:assistance:state:v3:*` conserva el resultado o el fallo
  y el estado de notificación, por lo que una entrega fallida no vuelve a
  llamar a Assistance.
- `TelegramNotificationJob` conserva las notificaciones operativas existentes;
  `TelegramAssistanceNotificationJob` procesa únicamente las entregas de
  Assistance. Ambos usan identificadores BullMQ con guiones, no `:`.
- `sessionId` es el `correlationId` estable. `requestId`, `jobId` y
  `assistanceRequestId` se registran como identificadores independientes.
  `X-Correlation-ID` y `Idempotency-Key` se envían por separado.

Las respuestas exitosas y los estados recuperados desde Redis se validan en
runtime. Los logs contienen metadatos de la operación, nunca imágenes Base64,
documentos completos, tokens ni respuestas financieras completas.
