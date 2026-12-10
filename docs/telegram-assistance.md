# Conversación financiera por Telegram

Glória Finance es dueño de la máquina de estados. Glória Assistance recibe una
solicitud completa, no cada mensaje de Telegram. Este cambio no crea ningún asiento
financiero.

## Configuración

- Mantener el token del bot, el secreto del webhook y la URL existentes.
- Permitir las actualizaciones de Telegram `message` y `callback_query`.
- Redis es obligatorio para las sesiones de conversación, incluso cuando
  `CACHE_DRIVER=memory`.
- Configurar `GLORIA_ASSISTANCE_URL` (endpoint HTTPS completo) y
  `GLORIA_ASSISTANCE_TOKEN`. El cliente HTTP es un ejemplo, no un contrato de
  servicio verificado.

## Flujos

- Compra: centro de costo → cuenta de disponibilidad → comprobantes de la factura.
- Ingreso: concepto financiero (INCOME) → cuenta de disponibilidad → comprobantes.
- Gasto: concepto financiero (OUTGO) → centro de costo → cuenta de disponibilidad →
  comprobantes.

## Idioma

El idioma de la conversación es el mismo que la aplicación usa para el usuario
autenticado: primero `settings.lang` del miembro y, si no existe, `lang` de la iglesia.
El `language_code` del perfil de Telegram solo se usa como respaldo cuando ninguno de los
dos se puede resolver (por ejemplo, un usuario todavía no vinculado). Es el mismo
criterio que usa el inicio de sesión para generar el enlace de vinculación.

El idioma se resuelve en cada mensaje y se actualiza en la sesión, así que un cambio de
idioma del usuario se aplica de inmediato y una sesión abierta no queda fijada al idioma
anterior. `/start` descarta la operación en curso y vuelve a mostrar el menú principal.

El teclado principal de respuestas usa etiquetas localizadas. Los botones inline se
refieren a la sesión, la revisión y el índice de la opción, no a identificadores
financieros arbitrarios enviados por el usuario. Los catálogos están acotados por
iglesia y activos; las cuentas de inversión se excluyen porque no pueden financiar una
compra o un gasto. El usuario debe tener el permiso existente de compras o de registro
financiero (o ser superusuario). La autorización se vuelve a comprobar al procesar el
despacho usando el servicio RBAC existente, incluida su política de caché actual.

Una sola operación sin terminar por usuario/iglesia/chat vinculados. TTL de la sesión en
Redis: 30 minutos desde la última mutación de estado. Usar /cancel o el botón inline
Cancelar. Los archivos se referencian por el file ID de Telegram, con un máximo de cinco
archivos JPEG/PNG/PDF de 5 MiB cada uno. Cada foto de un álbum es una actualización
separada. Esperar la confirmación del bot para cada comprobante antes de presionar
Finalizar. El bot exige un Finalizar explícito en lugar de adivinar cuándo terminó un
álbum.

El lock de Redis serializa las actualizaciones de la sesión, su lease (concesión) se
verifica en cada escritura y las solicitudes ocupadas reciben un error HTTP reintentable.
Los IDs de actualización se conservan durante 48 horas. La revisión invalida los botones
de pasos y cargas anteriores. El borrador se limpia solo después de que BullMQ confirma
el job (ID = UUID de la sesión). Configurar la persistencia de Redis y políticas sin
desalojo (no-eviction) apropiadas para producción; Redis no es un libro contable.

## Contrato de ejemplo de Assistance

POST a GLORIA_ASSISTANCE_URL; Bearer token; Idempotency-Key = requestId.

Cuerpo JSON:

```json
{
  "requestId": "session-uuid",
  "operationType": "PURCHASE",
  "lang": "pt-BR",
  "country": "BR",
  "images": ["data:image/jpeg;base64,BASE64"]
}
```

`operationType` es la acción de la sesión (`PURCHASE`, `INCOME` o `EXPENSE`), `lang` y
`country` salen de la resolución del idioma (miembro → iglesia), y cada `images[i]` es un
data URL con el MIME real del comprobante, porque el contrato ya no envía el MIME en un
campo aparte. El endpoint debe ser HTTPS completo, sin credenciales embebidas.

Respuesta JSON de ejemplo:

```json
{
  "status": "VALID",
  "operationType": "PURCHASE",
  "extraction": {
    "purchase": { "purchaseDate": "2026-01-10", "currency": "BRL", "items": [] },
    "charges": [],
    "tax": "0.00",
    "total": "0.00"
  }
}
```

El cliente de ejemplo acepta esa respuesta y la almacena durante 48 horas en
`telegram:assistance:result:<encoded churchId>:<encoded userId>:<sessionId>`.
No confía ni ejecuta la extracción. Un consumidor futuro debe validar el DTO real de
compra/registro financiero, resolver el financialConceptId de la compra dentro de la
iglesia, validar el período y los permisos, almacenar los documentos de respaldo,
confirmar y registrar la operación de forma idempotente. Assistance debe respetar
Idempotency-Key para evitar generaciones repetidas cuando la red o Redis fallan después
de una respuesta exitosa.

El worker de la cola hace tres intentos (dos reintentos) y los jobs fallidos se
conservan siete días para revisión. Se envía una notificación de fallo final de mejor
esfuerzo a un usuario vinculado autorizado. La reconciliación manual de los jobs
fallidos y el registro durable del asiento financiero quedan fuera de este ejemplo. No
desplegar sin confirmar el contrato real de Assistance, la retención de datos y el
comportamiento de extremo a extremo.

## Tests

`bun test test/Webhook/Telegram.controller.spec.ts test/Webhook/TelegramFlow.spec.ts test/package`
y `bun run typecheck`. Se necesitan pruebas de integración con Redis, Telegram y
Assistance reales antes del release.
