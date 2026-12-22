# Flujo de compras y gastos por Telegram — diagramas

> Diagrama de proceso del flujo común implementado en `src/package/chatbot`, desde el
> mensaje del usuario hasta el registro financiero confirmado. `PURCHASE` usa
> `TelegramPurchaseRegistration`/`RecordPurchase`; `EXPENSE` comparte la máquina de
> estados y la coordinación, pero delega en `TelegramExpenseRegistration` y
> `CreateFinancialRecord`. `EXPENSE` permanece deshabilitado en producción hasta ERP
> EXPENSE 04; los diagramas usan `PURCHASE` como camino principal.

## Actores y componentes

| Componente               | Rol                                                                  | Código                                                               |
| ------------------------ | -------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Telegram                 | Canal privado del usuario vinculado                                  | API externa                                                          |
| `TelegramController`     | Webhook `/webhooks/telegram`; valida el secret y normaliza el update | `src/Webhook/infrastructure/http/controllers/Telegram.controller.ts` |
| `TelegramFlowService`    | Máquina de estados de la conversación                                | `src/package/chatbot/services/TelegramFlow.service.ts`               |
| `TelegramSessionService` | Lock, deduplicación por `updateId` y sesión en Redis                 | `src/package/chatbot/services/TelegramSession.service.ts`            |
| `FinancialTools`         | Catálogos de centros de costo, cuentas y conceptos                   | `src/package/chatbot/services/chatbot/FinancialTools.ts`             |
| MongoDB                  | Usuarios, iglesia, catálogos financieros                             | Repositorios existentes                                              |
| BullMQ                   | Cola `TelegramAssistanceJob`                                         | `src/package/chatbot/services/TelegramFlow.factory.ts`               |
| `TelegramAssistanceJob`  | Valida la sesión, coordina extracción y registro por operación       | `src/package/chatbot/jobs/TelegramAssistance.job.ts`                 |
| `TelegramExpenseRegistration` | Registro transaccional e idempotente de gastos                 | `src/package/chatbot/services/TelegramExpenseRegistration.ts`        |
| `TelegramPurchaseRegistration` | Registro transaccional e idempotente de compras               | `src/package/chatbot/services/TelegramPurchaseRegistration.ts`       |
| `TelegramChatBotService` | Envía mensajes y descarga adjuntos                                   | `src/package/chatbot/services/ChatBot.service.ts`                    |
| `GCPAuthService`         | ID token de Google vía ADC, cacheado 50 min                          | `src/package/gcp/infrastructure/GCPAuth.service.ts`                  |
| Glória Assistance        | Extracción de la factura (contrato v2)                               | Servicio externo                                                     |

---

## 1. Secuencia completa (camino feliz)

```mermaid
sequenceDiagram
    autonumber
    actor U as Usuario
    participant TG as Telegram
    participant WC as TelegramController
    participant FL as TelegramFlowService
    participant RD as Redis
    participant DB as MongoDB
    participant Q as BullMQ
    participant JOB as TelegramAssistanceJob
    participant CB as TelegramChatBotService
    participant GA as GCPAuthService
    participant AS as Gloria Assistance

    U->>TG: "🛒 Registrar una compra"
    TG->>WC: POST /webhooks/telegram
    WC->>WC: valida secret y normaliza update
    WC->>FL: execute(event)
    FL->>DB: resuelve usuario vinculado y permisos
    FL->>RD: lock + lee sesión (dedupe por updateId)
    FL->>DB: idioma del miembro/iglesia
    FL->>DB: centros de costo activos
    FL-->>TG: prompt + botones inline
    TG-->>U: muestra centros de costo

    U->>TG: toca un centro de costo
    TG->>WC: callback_query
    WC->>FL: execute(event)
    FL->>RD: lock + lee sesión
    FL->>DB: revalida el catálogo
    FL->>RD: guarda costCenterId
    FL->>DB: cuentas de disponibilidad activas
    FL-->>TG: prompt + botones inline
    TG-->>U: muestra cuentas

    U->>TG: toca una cuenta
    TG->>WC: callback_query
    WC->>FL: execute(event)
    FL->>DB: revalida el catálogo
    FL->>RD: guarda availabilityAccountId
    FL-->>TG: pide la descripción
    TG-->>U: "Describe el propósito de la compra"

    U->>TG: "Compra de tóner"
    TG->>WC: message (texto)
    WC->>FL: execute(event)
    FL->>FL: valida 3–160, sin comandos ni menú
    FL->>RD: guarda description
    FL-->>TG: pide las fotos
    TG-->>U: "Envía fotos JPEG o PNG"

    U->>TG: una o más fotos
    TG->>WC: message (photo)
    WC->>FL: execute(event)
    FL->>FL: valida MIME, 5 MiB, 10 archivos, 20 MiB
    FL->>RD: guarda attachment
    FL-->>TG: contador + botón Finalizar

    U->>TG: Finalizar
    TG->>WC: callback_query
    WC->>FL: execute(event)
    FL->>FL: isComplete
    FL->>RD: session.ready = true
    FL->>Q: add job (jobId = sessionId, attempts = 3)
    FL->>RD: borra la sesión
    FL-->>TG: menú + "solicitud en cola"
    TG-->>U: "Solicitud enviada para procesamiento"

    Q->>JOB: handle(session)
    JOB->>DB: revalida permisos y catálogos
    JOB->>DB: carga conceptos PURCHASE activos
    JOB->>CB: downloadFile por adjunto
    CB->>TG: getFile + descarga de bytes
    CB-->>JOB: Base64 + MIME verificado
    JOB->>GA: getToken(endpoint)
    GA->>GA: GoogleAuth (ADC) + caché 50 min
    GA-->>JOB: ID token
    JOB->>AS: POST /v1/extractions (Bearer + Idempotency-Key)
    AS-->>JOB: respuesta v2 (status, purchase, issues)
    JOB->>RD: cachea el resultado 48 h
    alt VALID + MATCHED
        JOB->>JOB: revalida contexto y catálogos
        JOB->>DB: valida mes financiero UTC
        JOB->>CB: almacena comprobante PDF
        JOB->>DB: ejecuta RecordPurchase
        DB-->>JOB: compra y movimiento confirmados
        JOB->>RD: guarda registro REGISTERED
        JOB-->>TG: confirmación definitiva
    else VALID + UNDEFINED/ERROR
        JOB-->>TG: solicita selección manual de concepto
        TG-->>U: conceptos compatibles
    else INVALID/INCOMPLETE/REVIEW_REQUIRED
        JOB-->>TG: informa que no puede registrar
    end
    TG-->>U: resultado del procesamiento
```

La respuesta de Assistance cacheada representa una **extracción completada**;
no representa un registro financiero hasta que el caso de uso
(`RecordPurchase` para compras o `CreateFinancialRecord` para gastos) termina
con éxito y su transacción queda confirmada.

Para `EXPENSE`, la secuencia usa los mismos pasos con las diferencias de
operación: conceptos financieros `OUTGO`, exactamente una imagen de comprobante,
respuesta `expense` (`date`, `currency`, `amount`) en lugar de `purchase`, y
confirmación por `TelegramExpenseRegistration` con `CreateFinancialRecord`.

## 1.1 Registro y selección manual

El job coordina ambos tipos de operación discriminando explícitamente por
`session.action` y `response.operationType`; no existe un coordinador genérico
adicional. `TelegramPurchaseRegistration` atiende únicamente `PURCHASE` y
`TelegramExpenseRegistration` únicamente `EXPENSE`. Antes de almacenar el
comprobante y antes de ejecutar el caso de uso vuelven a validar el usuario, el
permiso de la acción (`purchases:manage` o `financial_records:create`), la
iglesia, el concepto compatible (PURCHASE u OUTGO), el centro de costo, la cuenta
de disponibilidad no perteneciente a inversión, los datos documentales y el mes
financiero UTC. La cuenta seleccionada es la fuente de verdad de la moneda: se
usa su `symbol` sin comparar ni convertir el código ISO documental.

Para `VALID + MATCHED` el job registra automáticamente. Para
`VALID + UNDEFINED` o `VALID + ERROR`, la selección de concepto se persiste
primero como `RESOLVED` y luego se encola la continuación en la misma cola
`TelegramAssistanceJob`, con un `jobId` estable:
`telegram-purchase-registration-<sessionId>` o
`telegram-expense-registration-<sessionId>`. La continuación reutiliza la
respuesta cacheada y nunca vuelve a llamar a Assistance. Si falla el encolado,
un callback repetido recupera la continuación; el lock Redis solo protege la
persistencia de la selección. El tipo de continuación y la acción de la sesión
deben coincidir; un job con prefijo incoherente se rechaza.

La operación pendiente usa una unión discriminada que relaciona `PURCHASE` con
la respuesta de compra y `EXPENSE` con la de gasto, conservando la caché v4 y
los estados `PENDING`, `RESOLVED` y `CANCELLED`. Las opciones manuales salen
exclusivamente de `state.financialConcepts`, el catálogo originalmente enviado a
Assistance, y al presentarse o refrescarse se filtran por los conceptos que
siguen activos para la iglesia y el tipo de operación; nunca se ofrecen
conceptos creados después de la extracción. La selección usa el índice mostrado
sobre las opciones persistidas, por lo que un reordenamiento del catálogo no
cambia el concepto elegido. Se preservan la revisión, paginación, cancelación,
expiración, callbacks obsoletos y la revalidación de identidad y permisos.

`INVALID`, `INCOMPLETE` y `REVIEW_REQUIRED` no generan compras ni gastos.

## 1.2 Idempotencia y recuperación

Para compras, la identidad lógica es
`Purchase.deterministicPurchaseId(churchId, sessionId)`. Antes de subir un
comprobante se consulta la compra existente. Si existe, se reutiliza su
`invoice` y se vuelve a ejecutar `RecordPurchase` para comprobar la equivalencia
completa; la existencia de una compra por sí sola no se considera suficiente.
En una carrera, la referencia de la compra ganadora se reutiliza y se verifica
de nuevo. Conflictos de importe, productos, concepto, cuenta o centro de costo
se rechazan.

Para gastos, la identidad determinística de `TelegramExpenseRegistration` se
deriva de la iglesia y la sesión y se reutiliza al recuperar. Una reejecución
equivalente devuelve el registro existente sin volver a aplicar saldos, maestros
o movimientos bancarios ni generar otro comprobante; los registros `PENDING` o
`VOID` no se aceptan como recuperación y los conflictos de datos se rechazan.

Un archivo generado por el intento actual solo se elimina cuando se confirma
que no quedó asociado a una compra persistida. Ante un resultado transaccional
incierto o un registro confirmado no se elimina. Si falla únicamente la
persistencia del estado o la notificación posterior, el estado `REGISTERED`
permite reintentar sin volver a crear el registro; si la persistencia de Redis
falla después del commit, el reintento vuelve a consultar la identidad
determinística de forma idempotente.

La continuación manual lleva en el job BullMQ la selección, el contexto de
identidad y los datos necesarios para revalidar la operación. La extracción
documental validada permanece en Redis; el job no la copia como una segunda
fuente ni vuelve a llamar a Assistance. Si la caché falta, está corrupta o
expirada, se aplica el tratamiento de error existente sin iniciar una nueva
extracción. El estado de notificación se actualiza con un compare-and-set
atómico del valor JSON bruto: TypeScript conserva su estructura y Lua solo
compara y escribe, renovando el TTL de 48 horas. Cada generación de notificación
tiene su `deliveryId`; una notificación manual obsoleta no puede sobrescribir ni
marcar como entregada una confirmación financiera posterior, y los permisos se
revalidan antes de entregar notificaciones diferidas.

Los jobs históricos creados antes de activar el registro automático conservan
su identidad y se dejan terminar o revisar según su flujo original. No se
reactivan para registrar compras ni gastos y no se eliminan trabajos
financieros; solo los jobs con prefijo de registro autorizado y coherente con la
operación pueden ejecutar el servicio de registro correspondiente.

---

## 2. Estados de la conversación

```mermaid
stateDiagram-v2
    [*] --> COST_CENTER: inicia compra
    COST_CENTER --> AVAILABILITY_ACCOUNT: centro de costo elegido
    AVAILABILITY_ACCOUNT --> DESCRIPTION: cuenta elegida
    DESCRIPTION --> ATTACHMENTS: descripción válida
    ATTACHMENTS --> ATTACHMENTS: foto aceptada, duplicada o rechazada
    ATTACHMENTS --> READY: Finalizar con descripción + al menos 1 foto
    READY --> [*]: job encolado y sesión borrada

    COST_CENTER --> [*]: /cancel o /start
    AVAILABILITY_ACCOUNT --> [*]: /cancel o /start
    DESCRIPTION --> [*]: /cancel o /start
    ATTACHMENTS --> [*]: /cancel o /start
```

- Una sola operación sin terminar por usuario/iglesia/chat.
- La sesión vive en Redis con TTL de 30 minutos desde la última mutación.
- Los botones inline llevan `sesión + revisión + índice`; una revisión vieja no
  puede seleccionar una opción.
- El botón **Finalizar** solo aparece cuando la descripción y al menos una foto
  están completas.
- Gasto comparte el mismo motor, coordinación y registro por Telegram; sin embargo
  `EXPENSE` sigue oculto del menú y deshabilitado en producción
  (`TELEGRAM_AVAILABLE_ACTIONS = ["PURCHASE"]`) hasta ERP EXPENSE 04. Ingreso sigue
  oculto y deshabilitado.

---

## 3. Validaciones del job antes de enviar

```mermaid
flowchart TD
    A["Job recibe la sesión"] --> B{"ready e isComplete?"}
    B -- no --> ERR["Error técnico<br/>reintenta 3 veces"]
    B -- sí --> C{"permiso vigente?"}
    C -- no --> R1["Notifica rechazo<br/>termina sin reintento"]
    C -- sí --> D{"acción disponible?"}
    D -- no --> R2["Notifica no disponible<br/>termina sin reintento"]
    D -- sí --> E{"catálogos siguen activos?"}
    E -- no --> R1
    E -- sí --> F{"resultado en caché?"}
    F -- sí --> CACHED{"registro en caché?"}
    CACHED -- REGISTERED --> OK1["Reintenta confirmación<br/>sin registrar de nuevo"]
    CACHED -- pendiente --> MANUAL{"selección RESOLVED?"}
    MANUAL -- sí --> REG["Revalida y registra con el servicio<br/>de la operación sin llamar a Assistance"]
    MANUAL -- no --> OK2["Reutiliza extracción"]
    F -- no --> G{"país y locale soportados?"}
    G -- no --> R3["Notifica región no soportada"]
    G -- sí --> H{"conceptos PURCHASE/OUTGO<br/>entre 1 y 200?"}
    H -- 0 --> R4["Notifica sin conceptos activos"]
    H -- más de 200 --> R1
    H -- 1 a 200 --> I{"descripción y adjuntos<br/>dentro de límites de la operación?"}
    I -- no --> R1
    I -- sí --> J["Descarga adjuntos<br/>PURCHASE 1–10; EXPENSE 1; ≤ 20 MiB"]
    J --> K["Token GCP + POST a Assistance"]
    K --> L["Cachea resultado 48 h"]
    L --> OK3["Registra automáticamente si VALID + MATCHED<br/>con el servicio de la operación"]
    K -. error técnico .-> ERR
```

---

## 4. Petición a Glória Assistance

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

- `provider`, `model` y `reasoningEffort` salen de variables de entorno.
- `financialConcepts` son los conceptos activos de la iglesia según la operación:
  `PURCHASE` usa conceptos PURCHASE y `EXPENSE` conceptos OUTGO.
- `images` es Base64 plano, sin prefijo `data:`; `PURCHASE` envía 1–10 imágenes
  JPEG/PNG de 5 MiB cada una y 20 MiB acumulados; `EXPENSE` envía exactamente una.
- Para `EXPENSE`, la respuesta contiene `expense` (`date`, `currency`, `amount`) en
  lugar de `purchase`; el contrato HTTP es el mismo para ambas operaciones.
- `Authorization: Bearer <ID token de Google>` e `Idempotency-Key = requestId`.
- La audiencia del token es `GLORIA_ASSISTANCE_URL`.

---

## 5. Fallos y reintentos

| Situación                                                                                          | Comportamiento                                                                             |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Redis ocupado (lock)                                                                               | El webhook responde 500; Telegram reintenta el update                                      |
| Update repetido                                                                                    | Se ignora por `updateId` durante 48 h                                                      |
| Permiso revocado, catálogo inactivo, región no soportada, sin conceptos, adjuntos fuera de límite o registro rechazado | Se notifica al usuario con el mensaje localizado de la operación y el job termina sin reintento |
| Telegram o Assistance con error técnico, o registro técnico                                       | El job reintenta 3 veces con backoff exponencial de 5 s; al agotarse avisa del fallo final |
| Resultado ya generado                                                                              | Se reutiliza la caché y no se vuelve a llamar a Assistance                                 |
| Sesión sin terminar                                                                                | TTL de 30 min; el usuario debe reiniciar la compra                                         |

## Referencias

- Contrato y operación: [`telegram-assistance.md`](./telegram-assistance.md)
- Definición de pasos: `src/package/chatbot/types/TelegramFlow.definition.ts`
- Motor: `src/package/chatbot/services/TelegramFlow.service.ts`
- Job: `src/package/chatbot/jobs/TelegramAssistance.job.ts`
