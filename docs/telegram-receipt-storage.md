# Almacenamiento de comprobantes de Telegram

`TelegramReceiptStorage` recibe los `TelegramAttachment` de una operación, descarga cada imagen mediante `TelegramChatBotService.downloadFile()`, genera un PDF en memoria con una página por imagen y lo almacena usando `StorageProviderService`.

## Contrato

```ts
async store(attachments: TelegramAttachment[]): Promise<string>
```

El resultado es exclusivamente la referencia devuelta por `IStorageService.uploadFile()`. El archivo se sube con nombre `invoice.pdf` y tipo MIME `application/pdf`; `StorageGCP` conserva la generación de nombre, bucket y estructura de directorios existentes.

El servicio reutiliza `MAX_ATTACHMENTS`, `MAX_ATTACHMENT_BYTES`, `MAX_TOTAL_ATTACHMENT_BYTES` y `ATTACHMENT_MIME_TYPES`. Valida los bytes decodificados, no solo los metadatos de Telegram, y procesa JPEG/PNG en el orden recibido. Cada página conserva las dimensiones originales de su imagen.

Para controlar la memoria durante la decodificación se aplican límites propios del procesamiento PDF: `12.000.000` píxeles por imagen y `24.000.000` píxeles acumulados por operación. Son presupuestos independientes de los límites de bytes de Telegram; equivalen aproximadamente a 48 MiB y 96 MiB de memoria RGBA máxima, respectivamente, antes de considerar el resto del proceso. Una imagen que excede cualquiera de ellos se rechaza y no se redimensiona.

Antes de incrustar una imagen, `sharp` verifica sus dimensiones, que el formato real coincida con el MIME declarado y realiza una decodificación completa con validación estricta (`failOn: "warning"`). La salida de `sharp` se descarta inmediatamente; las imágenes originales se entregan a `pdf-lib` sin recomprimir, redimensionar ni transformar.

El PDF se entrega al proveedor mediante `arrayBuffer()` y no mediante una propiedad enumerable `data`. Así, el contenido binario no forma parte del objeto que `StorageGCP` incorpora a sus logs, manteniendo el tipo MIME `application/pdf` y la referencia devuelta por el proveedor.

Si una descarga, validación, conversión PDF o subida falla, el error se propaga y no se intenta subir un PDF incompleto. El servicio no registra operaciones financieras ni garantiza idempotencia de la subida: la generación UUID y el posible archivo huérfano aceptado por la decisión arquitectónica permanecen en `StorageGCP`. La reutilización de `invoice` y la limpieza de archivos no utilizados quedan fuera de esta tarea.
