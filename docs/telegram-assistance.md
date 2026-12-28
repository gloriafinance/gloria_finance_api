# Conversación financiera por Telegram

Glória Finance es dueño de la máquina de estados. Glória Assistance recibe una
solicitud completa, no cada mensaje de Telegram. Una extracción válida y clasificada
como `MATCHED` puede continuar automáticamente hasta registrar la compra o el gasto; la
selección manual usa la misma continuación antes de confirmar el movimiento.

## Configuración

- Mantener el token del bot, el secreto del webhook y la URL existentes.
- Permitir las actualizaciones de Telegram `message` y `callback_query`.
- Redis es obligatorio para las sesiones de conversación, incluso cuando
  `CACHE_DRIVER=memory`.
- Configurar `GLORIA_ASSISTANCE_URL` (URL base HTTPS; el cliente añade
  `/v1/extractions`).
- El token de identidad de Google se obtiene con Application Default Credentials
  (cuenta de servicio en Cloud Run; `gcloud auth application-default login` en local).
  La audiencia del token es la URL base configurada en `GLORIA_ASSISTANCE_URL`.
- Configurar `GLORIA_ASSISTANCE_PROVIDER`, `GLORIA_ASSISTANCE_MODEL` y
  `GLORIA_ASSISTANCE_REASONING_EFFORT`. Glória Finance elige esa combinación por
  petición; no existen valores por defecto silenciosos.

## Flujos

- Compra: centro de costo → cuenta de disponibilidad → descripción del propósito →
  fotos de la factura.
- Gasto: centro de costo → cuenta de disponibilidad → descripción del propósito →
  una foto del comprobante.
- Ingreso en efectivo → cuenta → importe → hoy en la zona de la iglesia u otra fecha → motivo.
- Ingreso bancario → cuenta BANK o WALLET → una foto JPEG/PNG del comprobante → motivo.

`TELEGRAM_AVAILABLE_ACTIONS` habilita PURCHASE, EXPENSE e INCOME en esta rama.
La disponibilidad efectiva en producción queda condicionada a la aprobación del PR,
la validación E2E y la autorización explícita del propietario. Productor, worker,
callbacks y entrega diferida comprueban la disponibilidad; no existe un feature flag
adicional ni una segunda etiqueta de menú.

La descripción de la operación es texto libre del usuario: 3–160 caracteres, sin
comandos ni etiquetas del menú. El bot la pide como «¿Para qué fue la compra?» y muestra
ejemplos como «Compra de productos para organizar un culto especial» o «Compra realizada
para una venta». Viaja a Glória Assistance y es la `description` de `RecordPurchase` o
del registro financiero de gasto o ingreso.

## Registro INCOME

El acuse de BullMQ indica que el ingreso está en proceso. Solo se comunica el éxito
después del retorno de `CreateFinancialRecord.execute`, con fecha UTC, importe,
símbolo de la cuenta, concepto y cuenta del registro confirmado. El worker vuelve
a consultar la región y la zona de la iglesia y comprueba la modalidad contra la
cuenta activa. Una zona IANA inválida se rechaza antes de descargar comprobantes o
llamar a Assistance. Las cuentas BANK solo entran al catálogo si tienen un
`source.bankId` no vacío y de tipo string y si el `Bank` activo pertenece a la
iglesia. CASH no requiere banco. WALLET sin `source.bankId` es manual; una WALLET
con ese campo debe resolver un banco manual válido. Se exige vinculación Telegram
vigente y `financial_records:create` según la política RBAC del ERP.

El [contrato INCOME](https://github.com/gloriafinance/gloria-assistance/blob/main/docs/INCOME_CONTRACT.md)
recibe motivo y catálogo original de 1 a 200 conceptos activos con IDs literales.
El ERP no envía importe, fecha, moneda ni modalidad como campos adicionales.

| Cuenta | Imágenes y respuesta | Datos contables | Efectos |
| --- | --- | --- | --- |
| CASH | `images: []`, propiedad `income` ausente | `receivedAmount` y `receivedDate` de sesión | RECONCILED, sin PDF |
| BANK | Una imagen Base64 y propiedad `income` obligatoria | Solo `income.amount` e `income.date` | CLEARED, PDF original y DEPOSIT con `source.bankId` |
| WALLET | Modalidad BANK | Mismos datos documentales | CLEARED, PDF original, sin movimiento bancario |

La moneda procede de la cuenta, sin FX. Se exige un decimal positivo con centavos
exactos y fecha real hasta el día local de la iglesia, persistida a medianoche UTC.
Se valida el mes antes de subir el PDF y de nuevo en la transacción. El núcleo
persiste el registro AUTO, incrementa saldo y maestro de disponibilidad y registra
el movimiento cuando corresponde en una sola transacción, sin centro de costo.

- VALID y MATCHED registra con el concepto devuelto. INVALID, INCOMPLETE y
  REVIEW_REQUIRED finalizan sin registrar ni ofrecer selección.
- VALID y UNDEFINED o ERROR ofrece el catálogo original. Los callbacks solo aceptan
  una operación PENDING vigente, con permiso e identidad válidos, y guardan RESOLVED
  bajo lock antes del job `telegram-income-registration-<sessionId>`. Un callback
  repetido recupera el despacho sin cambiar la selección. CANCELLED es terminal.
  Después de persistir RESOLVED y encolar el job, la continuación conserva la
  evidencia de autorización en el estado SUCCESS de Redis y puede ejecutarse aunque
  la clave de la operación pendiente expire o desaparezca. Si la operación todavía
  existe, debe ser coherente; una operación PENDING expirada, una selección cambiada
  o una operación CANCELLED se rechazan. La continuación nunca vuelve a llamar a
  Assistance.
- El job inicial conserva `telegram-assistance-registration-<sessionId>`. Redis v4
  guarda resultado y catálogo antes de registrar, con una huella de modalidad,
  valores manuales, cuenta, motivo y archivos. El estado pendiente conserva
  los datos de continuación. La escritura condicional protege la primera respuesta
  y CAS protege la confirmación y la entrega por `deliveryId`. Una notificación
  fallida con REGISTERED solo reintenta entrega. La pérdida de Redis o una caída
  antes de persistir la respuesta impiden garantizar una única llamada remota.
- MongoDB determina el resultado financiero. El ID usa SHA-256 de iglesia, sesión
  y operación INCOME, con referencia TELEGRAM_INCOME al mismo ID. Un reintento
  autorizado recupera el registro equivalente realizado incluso tras cierre o baja
  del catálogo. Un VOID o datos incompatibles generan conflicto. El PDF está fuera
  de MongoDB. Solo se limpia el archivo propio descartado con seguridad. Un commit
  incierto puede dejar un archivo sin referencia y requiere verificación.

### Política de cuentas con abonos automáticos

INCOME resuelve `source.bankId` mediante el repositorio de bancos, con la iglesia como
tenant. No se usan el nombre, las etiquetas comerciales ni coincidencias de texto. La
existencia de `source.bankId` por sí sola tampoco bloquea una cuenta: una BANK manual
activa y propia de la iglesia es elegible.

Una cuenta BANK o WALLET vinculada a un banco con `isConnectedProvider()` también puede
recibir ingresos externos al flujo de cobro online. Por eso una cuenta Asaas activa,
propia de la iglesia y con `source.bankId` válido aparece en el catálogo INCOME y se
revalida de la misma forma antes de descargar comprobantes y crear el registro
financiero. BANK sin vínculo válido, banco inexistente, inactivo o de otra iglesia
queda bloqueado.

Asaas busca la disponibilidad por `source.bankId` del evento, sin filtrar el tipo en esa
consulta. Un comprobante de ingreso externo puede registrarse por Telegram incluso en
una cuenta conectada a Asaas; esto no modifica el webhook ni el reconciliador. La
idempotencia por sesión evita repetir efectos de la misma sesión, pero no detecta
duplicidades entre un registro manual de Telegram y un pago que ya fue contabilizado
por webhook. Tampoco deduplica entre sesiones por importe, fecha o concepto.

La conciliación automática busca candidatos PENDING o CLEARED por iglesia, cuenta,
dirección, importe y fecha ±1 día. También existe vinculación manual. Pasar de
CLEARED a RECONCILED conserva los efectos ya aplicados. Ninguna de estas vías
impide crear dos registros por canales distintos. No se deduplica por importe, fecha ni
concepto.

### Validación E2E de ERP INCOME 04

Estas pruebas requieren una iglesia de prueba en BR o VE, un usuario Telegram vinculado
con `financial_records:create`, conceptos INCOME activos y cuentas aisladas. Registrar
los valores iniciales antes de cada caso: saldo de disponibilidad `1.000,00`, maestro
mensual `0,00` y cero registros/movimientos del caso. Después de un ingreso de `200,00`,
el saldo esperado es `1.200,00` y el maestro `200,00`. Repetir el mismo job debe conservar
ambos valores; dos sesiones distintas de `200,00` deben producir `2` registros y `400,00`.

En cada caso conservar el `requestId`, `correlationId`, `sessionId`, `jobId`,
`availabilityAccountId`, `financialConceptId`, `financialRecordId`, estados de extracción
y clasificación, estado financiero, importe/fecha, duración y resultado de notificación.
No guardar Base64, tokens, credenciales, descripción libre ni datos sensibles del
comprobante.

| Caso | Precondiciones y pasos | Resultado/evidencia | Estado |
| --- | --- | --- | --- |
| E2E-01 BR CASH, Hoy | Cuenta CASH activa. Elegir Registrar ingreso → cuenta → `200,00` → Hoy → motivo → finalizar. | `images: []`; Assistance recibe motivo y catálogo, sin importe/fecha/moneda. Registro INCOME `RECONCILED`, sin voucher, centro de costo ni movimiento; saldo `1.200,00`, maestro `200,00`. | PENDIENTE |
| E2E-02 BR CASH, otra fecha | Repetir CASH con una fecha pasada válida de la zona horaria de la iglesia. | Fecha del registro igual a la sesión; mismos efectos de E2E-01 y sin comprobante. | PENDIENTE |
| E2E-03 BR BANK | Cuenta BANK manual activa, propia y no conectada a proveedor. Enviar un único JPEG/PNG real, escribir motivo y finalizar. | Fecha/importe exclusivamente de Assistance; voucher original almacenado, estado `CLEARED`, un `DEPOSIT`, sin centro de costo; saldo `1.200,00`, maestro `200,00`. | PENDIENTE |
| E2E-04 VE BANK | Repetir E2E-03 en una iglesia VE con comprobante real. | Mismos resultados financieros, moneda de la cuenta sin conversión y evidencia equivalente para VE. | PENDIENTE |
| E2E-05 CASH manual | Preparar una respuesta `VALID + UNDEFINED/ERROR` y seleccionar un concepto INCOME mostrado. | No se llama Assistance por segunda vez; RESOLVED, evidencia Redis, registro `RECONCILED` una vez y recuperación idempotente tras repetir el job. | PENDIENTE |
| E2E-06 BANK manual | Cuenta BANK elegible, comprobante válido y clasificación `VALID + UNDEFINED/ERROR`; seleccionar concepto permitido. | RESOLVED antes de la continuación; voucher, `CLEARED`, un `DEPOSIT`, sin duplicar saldos/maestros al repetir. | PENDIENTE |
| E2E-07 ingreso externo en Asaas | Seleccionar una BANK/WALLET activa y propia cuyo banco tiene `isConnectedProvider()` (Asaas), adjuntar un comprobante de ingreso externo al cobro online, escribir el motivo y finalizar. | La cuenta aparece en el catálogo; Assistance recibe el comprobante y el registro INCOME se crea como `CLEARED` con el voucher original. Repetir el mismo job conserva la idempotencia por sesión. Comprobar que un pago ya contabilizado por webhook no se detecta como duplicado automáticamente. | PENDIENTE |

Para E2E-05/E2E-06 también probar catálogo reducido o reordenado, callback obsoleto,
cancelación y permiso revocado durante la selección. Para todos los casos comprobar
permisos, iglesia, región, configuración temporal y notificación posterior al commit.
La eventual transición `CLEARED → RECONCILED` debe conservar los efectos y no incrementar
de nuevo el saldo ni el maestro.

### Evidencia técnica de esta rama

- Suite afectada de Telegram: `169 pass`, incluyendo CASH, BANK, WALLET, permisos,
  selección manual, callbacks y regresiones de PURCHASE/EXPENSE.
- Redis real aislado (`REDIS_TEST_URL`, contenedor local no productivo): `3 pass`,
  incluyendo RESOLVED + evidencia CAS, desaparición de la operación pendiente,
  recuperación, idempotencia y notificación antigua.
- MongoDB real aislado en replica set local (`MONGO_TEST_URI`): `58 pass`, incluyendo
  atomicidad, rollback, concurrencia, idempotencia, saldos, maestros y movimientos.
- TypeScript: sin errores nuevos frente a `origin/main` (366 existentes en ambas bases).

La funcionalidad queda habilitada en esta rama, pero los siete escenarios reales con
Telegram, comprobantes y Gloria Assistance siguen PENDIENTES hasta que el propietario
los ejecute y aporte la evidencia. No se considera aprobada la disponibilidad en
producción, no se despliega y no se hace merge como parte de esta entrega.

## Idioma y región

El idioma de la conversación es el mismo que la aplicación usa para el usuario
autenticado: primero `settings.lang` del miembro y, si no existe, `lang` de la iglesia.
El `language_code` del perfil de Telegram solo se usa como respaldo cuando ninguno de los
dos se puede resolver (por ejemplo, un usuario todavía no vinculado). Es el mismo
criterio que usa el inicio de sesión para generar el enlace de vinculación.

El idioma se resuelve en cada mensaje y se actualiza en la sesión, así que un cambio de
idioma del usuario se aplica de inmediato y una sesión abierta no queda fijada al idioma
anterior. `/start` descarta la operación en curso y vuelve a mostrar el menú principal.

Glória Assistance solo admite iglesias en `BR` y `VE`. Una compra iniciada en otro país
se rechaza al comenzar con el mensaje de región no soportada; el job vuelve a validarlo.

El teclado principal de respuestas usa etiquetas localizadas. Los botones inline se
refieren a la sesión, la revisión y el índice de la opción, no a identificadores
financieros arbitrarios enviados por el usuario. Los catálogos están acotados por
iglesia y activos; las cuentas de inversión se excluyen porque no pueden financiar una
compra o gasto. El usuario debe tener el permiso de la acción (`purchases:manage` para
`PURCHASE`, `financial_records:create` para `EXPENSE` e `INCOME`) o ser superusuario. La
autorización se vuelve a comprobar al procesar el despacho y al entregar notificaciones
diferidas usando el servicio RBAC existente, incluida su política de caché actual.

Una sola operación sin terminar por usuario/iglesia/chat vinculados. TTL de la sesión en
Redis: 30 minutos desde la última mutación de estado. Usar /cancel o el botón inline
Cancelar. Los archivos se referencian por el file ID de Telegram. `PURCHASE` admite hasta
diez archivos JPEG/PNG de 5 MiB cada uno y 20 MiB acumulados; `EXPENSE` requiere
exactamente una imagen tanto en la conversación como en el worker. Cada foto de un álbum es una actualización
separada. Esperar la confirmación del bot para cada comprobante antes de presionar
Finalizar. El bot exige un Finalizar explícito en lugar de adivinar cuándo terminó un
álbum.

El lock de Redis serializa las actualizaciones de la sesión, su lease se verifica en cada
escritura y las solicitudes ocupadas reciben un error HTTP reintentable. Los IDs de
actualización se conservan durante 48 horas. La revisión invalida los botones de pasos y
cargas anteriores. El borrador se limpia solo después de que BullMQ confirma el job
(`telegram-assistance-registration-<sessionId>`). Los jobs creados antes de activar el
registro automático conservan sus IDs antiguos y no registran compras ni gastos por
accidente.
Configurar la persistencia de Redis y políticas sin desalojo apropiadas para producción;
Redis no es un libro contable.

## Contrato de Assistance

POST a `<GLORIA_ASSISTANCE_URL>/v1/extractions`, `Content-Type: application/json`;
`Authorization: Bearer <ID token de Google>` e `Idempotency-Key = requestId`. En Cloud
Run, IAM valida el token antes de llegar al handler Go; el handler no lo verifica. El
cliente obtiene el token con `GoogleAuth.getIdTokenClient` (Application Default
Credentials) y lo cachea 50 minutos por audiencia.

Cuerpo JSON:

```json
{
  "operationType": "PURCHASE",
  "provider": "deepseek",
  "model": "deepseek-flash",
  "reasoningEffort": "high",
  "lang": "pt-BR",
  "country": "BR",
  "description": "Compra de tóner para la oficina",
  "financialConcepts": [
    { "financialConceptId": "financialConcept-abc", "name": "Compra operativa" }
  ],
  "images": ["BASE64_SIN_DATA_URI"]
}
```

- `operationType` coincide con la acción de la sesión (PURCHASE, EXPENSE o INCOME).
- `provider`, `model` y `reasoningEffort` salen de las variables de entorno.
- `lang` es `pt-BR`, `es-VE`, `es` o `en`; `country` es `BR` o `VE`.
- `description` es el propósito escrito por el usuario (3–160 caracteres).
- `financialConcepts` son los conceptos activos de la iglesia, cargados por el job
  inmediatamente antes de llamar a Assistance: `PURCHASE` usa conceptos PURCHASE y
  `EXPENSE` usa conceptos OUTGO. `INCOME` usa conceptos INCOME. El máximo acordado es 200; una lista vacía se rechaza
  con un mensaje al usuario y sin llamar al servicio.
  Cada concepto puede incluir `description` (máx. 500); el job la envía cuando existe.
- `images[i]` es Base64 estándar con padding, **sin** prefijo `data:`; `PURCHASE` envía
  entre 1 y 10 imágenes JPEG/PNG de 5 MiB cada una y 20 MiB acumulados; `EXPENSE` envía
  exactamente una imagen.
- La URL base debe ser HTTPS, sin credenciales embebidas; el cliente añade
  `/v1/extractions`.

Respuesta JSON v2 para `PURCHASE`:

```json
{
  "requestId": "session-uuid",
  "operationType": "PURCHASE",
  "status": "VALID",
  "purchase": {
    "purchaseDate": "2026-01-10",
    "currency": "BRL",
    "total": "10.00",
    "tax": "0.00",
    "items": [
      { "name": "Toner", "quantity": "1", "price": "10.00", "total": "10.00" }
    ]
  },
  "issues": [],
  "financialConcept": {
    "financialConceptId": "financialConcept-abc",
    "status": "MATCHED"
  }
}
```

`purchase` es `null` cuando no existe una compra compatible. `financialConcept` es
obligatorio: `MATCHED` incluye el `financialConceptId` elegido por Assistance; `UNDEFINED`
indica que no se pudo determinar un concepto; `ERROR` que la clasificación falló;
`NOT_EVALUATED` que la extracción no está `VALID`. Una respuesta `VALID + MATCHED`
continúa automáticamente con el registro; `VALID + UNDEFINED/ERROR` solicita una
selección manual. Los estados documentales no válidos no crean compras ni gastos.

Para `EXPENSE`, la respuesta no contiene `purchase`; contiene `expense`, obligatorio y
nullable, con los campos `date`, `currency` y `amount` (`string | null`). El importe se
mantiene como string decimal. El contrato vigente está definido por los schemas de
[request](https://github.com/gloriafinance/gloria-assistance/blob/main/schemas/request.schema.json),
[response](https://github.com/gloriafinance/gloria-assistance/blob/main/schemas/response.schema.json)
y [EXPENSE_EXTRACTION_CONTRACT.md](https://github.com/gloriafinance/gloria-assistance/blob/main/docs/EXPENSE_EXTRACTION_CONTRACT.md).

El job valida y almacena la respuesta durante 48 horas en
`telegram:assistance:state:v4:<encoded churchId>:<encoded userId>:<sessionId>` antes
de iniciar cualquier registro. La coordinación es común y discrimina explícitamente por
`session.action` y `response.operationType`: `PURCHASE` delega en
`TelegramPurchaseRegistration`, EXPENSE en `TelegramExpenseRegistration` e INCOME en
`TelegramIncomeRegistration`. Los tres reutilizan el contexto original,
revalidan usuario, permiso, iglesia, catálogos, datos documentales y mes financiero UTC,
y solo confirman el resultado cuando el caso de uso transaccional termina correctamente.

`TelegramPurchaseRegistration` construye el `RecordPurchaseRequest` y `RecordPurchase`
confirma la compra. `TelegramExpenseRegistration` usa conceptos `OUTGO`, exige un único
comprobante, convierte explícitamente el decimal del gasto y reutiliza
`CreateFinancialRecord` con una identidad determinística por iglesia y sesión. En ambos
registros la cuenta de disponibilidad seleccionada explícitamente es la fuente de verdad
de la moneda: se usa su `symbol` sin comparar ni convertir el código ISO documental. Las
notificaciones de éxito se envían solo después del éxito del registro confirmado y usan
el mismo símbolo de la cuenta.

La identidad lógica es `Purchase.deterministicPurchaseId(churchId, sessionId)`. Antes
de almacenar un nuevo PDF se consulta la compra existente y se reutiliza su `invoice`.
Los reintentos y carreras vuelven a ejecutar `RecordPurchase` para validar compra y
registro financiero, sin aceptar conflictos de contenido. Una compra existente se
consulta antes de validar catálogo activo o período abierto; la recuperación conserva
la autorización, la identidad, la equivalencia de contenido y la referencia `invoice`,
incluso si después se cerró el período o se desactivó un catálogo. No se recrean compras
anuladas, huérfanas o inconsistentes. Si la notificación falla después de una
transacción confirmada, el estado `REGISTERED` permite reentregarla sin registrar ni
almacenar nuevamente. La actualización del estado de notificación verifica el
`deliveryId` dentro de una operación Lua atómica, conservando el resto del estado y
renovando el TTL a 48 horas; una generación antigua no puede marcar como entregada una
notificación posterior.
La selección manual persiste `RESOLVED` antes de encolar una continuación con un job
estable: `telegram-purchase-registration-<sessionId>` para compras y
`telegram-expense-registration-<sessionId>` para gastos. El job de continuación debe
coincidir con `session.action` y con la respuesta cacheada; transporta solo el contexto
y el concepto seleccionado para revalidar identidad, iglesia, usuario, sesión, operación
y concepto. La extracción validada permanece en el estado cacheado en Redis, por lo que
las continuaciones RESOLVED de PURCHASE, EXPENSE e INCOME pueden ejecutarse aunque
expire la operación pendiente. Si falta la caché o está corrupta/expirada, falla
explícitamente y no llama a Assistance. No existe una
segunda copia duradera de la extracción ni una nueva llamada a Assistance.

En la selección manual se usan exclusivamente los conceptos del catálogo originalmente
enviado a Assistance (`state.financialConcepts`) que sigan activos y pertenezcan a la
iglesia y al tipo de operación; para `EXPENSE` son conceptos `OUTGO`. No se ofrecen
conceptos creados después de la extracción. El botón inline identifica la operación
pendiente, su revisión y el índice mostrado, por lo que un catálogo reordenado no cambia
el concepto elegido. La operación pendiente, el permiso, la vigencia, la revisión y la
identidad se revalidan en cada callback; una operación `CANCELLED` nunca se reactiva y un
callback repetido sobre `RESOLVED` recupera un encolado fallido sin modificar la
selección.

La actualización de una notificación usa `JSON.parse`/`JSON.stringify` en
TypeScript y un compare-and-set Lua sobre el valor JSON bruto. Así se preservan
arrays vacíos, valores nulos y el contenido documental completo. Si el valor
concurrente cambió, solo se reintenta de forma acotada mientras `deliveryId` siga
siendo la misma generación; la actualización CAS renueva el TTL a 48 horas.

Los jobs pendientes creados antes de activar el registro automático se consideran
históricos: no se reactivan para crear compras ni gastos y no se borran trabajos
financieros. El operador puede dejarlos finalizar por su flujo anterior o revisarlos
según el procedimiento operativo; únicamente un job con prefijo de registro autorizado
(`telegram-assistance-registration-`, `telegram-purchase-registration-` o
`telegram-expense-registration-`) y coherente con la operación puede ejecutar el servicio
de registro correspondiente. La respuesta documental, la operación pendiente y la
identidad de la notificación también deben corresponder a la acción de la sesión.

### Despliegue coordinado

El contrato v2 requiere actualizar `gloria-assistance` (schema de petición, prompt y
tests) para aceptar `description` y `financialConcepts` como campos obligatorios. Sin ese
cambio, el servicio responde `400 INVALID_INPUT` porque los objetos son cerrados. El orden
es: desplegar Assistance y, de inmediato, esta API; la ventana de error transitorio queda
cubierta por los tres intentos del job. No hay campos opcionales de transición ni alias.

## Cola y fallos

El worker de la cola hace tres intentos (dos reintentos) y los jobs fallidos se conservan
siete días para revisión. Se envía una notificación de fallo final de mejor esfuerzo a un
usuario vinculado autorizado.

Los rechazos de contrato/datos (permiso revocado, catálogo inactivo, operación no
disponible, región no soportada, sin conceptos activos de la operación, adjuntos fuera de
límite, período cerrado o documento inválido) se notifican al usuario y terminan sin
reintentos. Los mensajes localizados (español, portugués e inglés) distinguen compra y
gasto para extracción, selección manual, éxito y categorías de error de registro. Los
fallos técnicos de Telegram, red, Assistance o del registro se reintentan; después de
confirmar un registro, solo se reintenta la notificación y nunca se vuelve a registrar ni
almacenar el comprobante. Un resultado transaccional incierto conserva la extracción
cacheada y no afirma que el registro no haya ocurrido. La selección manual persiste
`RESOLVED` antes de encolar la continuación; un callback repetido recupera un fallo de
encolado sin llamar nuevamente a Assistance.

## Observabilidad

Cada actualización y cada job emiten logs estructurados con `requestId`, `service`,
`env` y, cuando existe sesión, `sessionId`, `churchId`, `userId`, `chatId`, `action`,
`lang` y `country`.

| Evento                                        | Cuándo                                         | Nivel |
| --------------------------------------------- | ---------------------------------------------- | ----- |
| `telegram.flow.update`                        | Llega una actualización al webhook             | debug |
| `telegram.flow.unlinked_user`                 | El chat no está vinculado                      | info  |
| `telegram.flow.started`                       | Se crea la sesión de compra                    | info  |
| `telegram.flow.step_completed`                | Se elige un catálogo o una descripción válida  | debug |
| `telegram.flow.finish_requested`              | El usuario presiona Finalizar                  | info  |
| `telegram.flow.completed`                     | Se valida y se despacha la sesión              | info  |
| `telegram.flow.rejected`                      | Permiso, acción o región no válidos            | warn  |
| `telegram.assistance.queued`                  | BullMQ confirma el job                         | info  |
| `telegram.assistance.started`                 | El worker toma el job                          | info  |
| `telegram.assistance.rejected`                | Validación del job; el motivo está en `reason` | warn  |
| `telegram.assistance.requesting`              | Se envía la petición a Assistance              | info  |
| `telegram.assistance.generated`               | Assistance responde (`status`, `durationMs`)   | info  |
| `gloria_assistance.request_body`              | Campos enviados (sin imágenes ni descripción)  | debug |
| `telegram.assistance.failed`                  | Error técnico; el job reintenta                | error |
| `gloria_assistance.request_completed`         | Respuesta HTTP válida del servicio             | info  |
| `queue.job_started` / `queue.job_completed`   | Ciclo del worker                               | info  |
| `queue.job_failed` / `queue.job_failed_final` | Fallo del job                                  | error |

- `LOG_LEVEL` controla el nivel mínimo (`debug` por defecto; `info` en producción para
  reducir volumen).
- `LOGGER_TRANSPORT` elige `stdout`, `gcp` o `axiom` y se respeta en cualquier entorno;
  `gcp`/`axiom` también escriben a stdout. En Cloud Run, stdout se captura igualmente.
  Si `gcp` no recibe entradas, revisa credenciales y `GCP_PROJECT_ID`; los fallos del
  transporte se reportan por `console.error` y stdout sigue funcionando.
- Nunca se registra el texto de la descripción, los bytes de las imágenes, el token ni
  el cuerpo de la respuesta de Assistance.
- Para seguir una compra: filtrar por `jsonPayload.sessionId="<uuid>"`; el job usa el
  mismo `sessionId` como `jobId`.
- Para resultados documentales de compra el mensaje incluye el `status` real de la extracción (`VALID`,
  `INVALID`, `INCOMPLETE`, `REVIEW_REQUIRED`), el total y los ítems cuando `purchase`
  existe, y hasta tres incidencias. El log `gloria_assistance.request_body` permite
  comparar los campos enviados con una prueba manual.

Ejemplo de consulta en Cloud Logging:

```text
jsonPayload.message:"telegram.assistance"
jsonPayload.sessionId="<uuid>"
```

## Tests

```bash
bun test test/Webhook/TelegramFlow.spec.ts test/Webhook/Telegram.controller.spec.ts test/package
# Exportar MONGO_TEST_URI (replica set) y REDIS_TEST_URL de instancias aisladas.
bun test test/Financial/integration/financialTransactionConsistency.integration.spec.ts test/package/telegram-assistance-state.integration.spec.ts
bun run typecheck
```

Las pruebas de integración del estado en Redis requieren `REDIS_TEST_URL` y las
transaccionales de MongoDB requieren `MONGO_TEST_URI`; cuando la variable no está
definida la suite se omite y no se considera aprobada. Las pruebas con Telegram y
Assistance reales siguen siendo necesarias antes del release.

## Referencias de arquitectura y decisiones

- [Arquitectura](https://app.notion.com/p/4305e45f3f2581099392e9840c372ee3)
- [Registro de decisiones](https://app.notion.com/p/4305e45f3f2581ce8f42db5dd1b192af)
- [Política documental](https://app.notion.com/p/4305e45f3f258155a330d22badfd3392)
