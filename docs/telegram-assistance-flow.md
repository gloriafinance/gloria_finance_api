# Flujo de compras por Telegram — diagramas

> Diagrama de proceso del flujo de **compras** implementado en
> `src/package/chatbot`, desde el mensaje del usuario hasta el registro
> financiero confirmado por `RecordPurchase`.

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
| `TelegramAssistanceJob`  | Valida la sesión y prepara la petición                               | `src/package/chatbot/jobs/TelegramAssistance.job.ts`                 |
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
no representa una compra registrada hasta que `RecordPurchase.execute()` termina
con éxito y su transacción queda confirmada.

## 1.1 Registro y selección manual

`TelegramPurchaseRegistration` es el único coordinador de la integración. Usa
`session.action` como autoridad y acepta únicamente `PURCHASE`. Antes de
almacenar el comprobante y antes de ejecutar el caso de uso vuelve a validar el
usuario, permiso `purchases:manage`, iglesia, concepto PURCHASE, centro de
costo, cuenta de disponibilidad no perteneciente a inversión, moneda explícita,
datos documentales y mes financiero UTC.

Para `VALID + MATCHED` el job registra automáticamente. Para
`VALID + UNDEFINED` o `VALID + ERROR`, la selección de concepto se persiste
primero como `RESOLVED` y luego se encola la continuación en la misma cola
`TelegramAssistanceJob`, con un `jobId` estable. La continuación reutiliza la
respuesta cacheada y nunca vuelve a llamar a Assistance. Si falla el encolado,
un callback repetido recupera la continuación; el lock Redis solo protege la
persistencia de la selección.

`INVALID`, `INCOMPLETE` y `REVIEW_REQUIRED` no generan compras.

## 1.2 Idempotencia y recuperación

La identidad lógica es `Purchase.deterministicPurchaseId(churchId, sessionId)`.
Antes de subir un comprobante se consulta la compra existente. Si existe, se
reutiliza su `invoice` y se vuelve a ejecutar `RecordPurchase` para comprobar la
equivalencia completa; la existencia de una compra por sí sola no se considera
suficiente. En una carrera, la referencia de la compra ganadora se reutiliza y
se verifica de nuevo. Conflictos de importe, productos, concepto, cuenta o
centro de costo se rechazan.

Un archivo generado por el intento actual solo se elimina cuando se confirma
que no quedó asociado a una compra persistida. Ante un resultado transaccional
incierto o una compra confirmada no se elimina. Si falla únicamente la
notificación posterior, el estado `REGISTERED` permite reintentar la entrega
sin crear otra compra ni subir otro comprobante.

La continuación manual lleva en el job BullMQ la selección, el contexto de
identidad y los datos necesarios para revalidar la operación. La extracción
documental validada permanece en Redis; el job no la copia como una segunda
fuente ni vuelve a llamar a Assistance. El estado de notificación se actualiza
con un compare-and-set atómico del valor JSON bruto: TypeScript conserva su
estructura y Lua solo compara y escribe, renovando el TTL de 48 horas.

Los jobs históricos creados antes de activar el registro automático conservan
su identidad y se dejan terminar o revisar según su flujo original. No se
reactivan para registrar compras ni se eliminan trabajos financieros; solo los
jobs con la identidad de registro autorizada pueden ejecutar `RecordPurchase`.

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
- Ingreso y gasto comparten el mismo motor con descripción, pero siguen ocultos
  del menú porque Glória Assistance solo soporta `PURCHASE`.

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
    MANUAL -- sí --> REG["Revalida y registra<br/>sin llamar a Assistance"]
    MANUAL -- no --> OK2["Reutiliza extracción"]
    F -- no --> G{"país y locale soportados?"}
    G -- no --> R3["Notifica región no soportada"]
    G -- sí --> H{"conceptos PURCHASE<br/>entre 1 y 200?"}
    H -- 0 --> R4["Notifica sin conceptos"]
    H -- más de 200 --> R1
    H -- 1 a 200 --> I{"descripción y adjuntos<br/>dentro de límites?"}
    I -- no --> R1
    I -- sí --> J["Descarga adjuntos<br/>1–10, ≤ 20 MiB"]
    J --> K["Token GCP + POST a Assistance"]
    K --> L["Cachea resultado 48 h"]
    L --> OK3["Registra automáticamente si VALID + MATCHED"]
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
- `financialConcepts` son los conceptos activos de tipo `PURCHASE` de la iglesia.
- `images` es Base64 plano, sin prefijo `data:`; 1–10 imágenes JPEG/PNG de 5 MiB
  cada una y 20 MiB acumulados.
- `Authorization: Bearer <ID token de Google>` e `Idempotency-Key = requestId`.
- La audiencia del token es `GLORIA_ASSISTANCE_URL`.

---

## 5. Fallos y reintentos

| Situación                                                                                          | Comportamiento                                                                             |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Redis ocupado (lock)                                                                               | El webhook responde 500; Telegram reintenta el update                                      |
| Update repetido                                                                                    | Se ignora por `updateId` durante 48 h                                                      |
| Permiso revocado, catálogo inactivo, región no soportada, sin conceptos o adjuntos fuera de límite | Se notifica al usuario y el job termina sin reintento                                      |
| Telegram o Assistance con error técnico                                                            | El job reintenta 3 veces con backoff exponencial de 5 s; al agotarse avisa del fallo final |
| Resultado ya generado                                                                              | Se reutiliza la caché y no se vuelve a llamar a Assistance                                 |
| Sesión sin terminar                                                                                | TTL de 30 min; el usuario debe reiniciar la compra                                         |

## Referencias

- Contrato y operación: [`telegram-assistance.md`](./telegram-assistance.md)
- Definición de pasos: `src/package/chatbot/types/TelegramFlow.definition.ts`
- Motor: `src/package/chatbot/services/TelegramFlow.service.ts`
- Job: `src/package/chatbot/jobs/TelegramAssistance.job.ts`
