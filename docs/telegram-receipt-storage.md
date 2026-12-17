# Almacenamiento de comprobantes de Telegram

`TelegramReceiptStorage` recibe los `TelegramAttachment` de una operación, descarga cada imagen mediante `TelegramChatBotService.downloadFile()`, genera un PDF en memoria con una página por imagen y lo almacena usando `StorageProviderService`.

## Contrato

```ts
async store(attachments: TelegramAttachment[]): Promise<string>
```

El resultado es exclusivamente la referencia devuelta por `IStorageService.uploadFile()`. El archivo se sube con nombre `invoice.pdf` y tipo MIME `application/pdf`; `StorageGCP` conserva la generación de nombre, bucket y estructura de directorios existentes.

El servicio reutiliza `MAX_ATTACHMENTS`, `MAX_ATTACHMENT_BYTES`, `MAX_TOTAL_ATTACHMENT_BYTES` y `ATTACHMENT_MIME_TYPES`. Valida los bytes decodificados, no solo los metadatos de Telegram, y procesa JPEG/PNG en el orden recibido. Cada página conserva las dimensiones originales de su imagen.

Si una descarga, validación, conversión PDF o subida falla, el error se propaga y no se intenta subir un PDF incompleto. El servicio no registra operaciones financieras ni garantiza idempotencia de la subida: la generación UUID y el posible archivo huérfano aceptado por la decisión arquitectónica permanecen en `StorageGCP`. La reutilización de `invoice` y la limpieza de archivos no utilizados quedan fuera de esta tarea.
