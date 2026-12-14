import { describe, expect, it, jest } from "bun:test"
import type Redis from "ioredis"
import {
  TelegramAssistanceJob,
  type TelegramAssistanceDependencies,
} from "@/package/chatbot/jobs/TelegramAssistance.job"
import {
  TelegramFlowService,
  type TelegramFlowBot,
} from "@/package/chatbot/services/TelegramFlow.service"
import type { TelegramSessionStore } from "@/package/chatbot/services/TelegramSession.service"
import type { TelegramPendingOperationStore } from "@/package/chatbot/services/TelegramPendingOperation.service"
import { pendingOperationCallbackData } from "@/package/chatbot/services/TelegramPendingOperation.service"
import type { TelegramPendingOperation } from "@/package/chatbot/types/TelegramPendingOperation.type"
import type {
  TelegramActor,
  TelegramEvent,
  TelegramOption,
  TelegramSession,
} from "@/package/chatbot/types/TelegramFlow.type"
import type { GloriaAssistanceResponse } from "@/package/chatbot/services/GloriaAssistance.client"

const actor: TelegramActor = {
  churchId: "church-1",
  userId: "user-1",
  chatId: "100",
  telegramUserId: "100",
  memberId: "member-1",
}

const createSession = (
  overrides: Partial<TelegramSession> = {}
): TelegramSession => ({
  churchId: actor.churchId,
  userId: actor.userId,
  chatId: actor.chatId,
  telegramUserId: actor.telegramUserId,
  sessionId: "session-1",
  action: "PURCHASE",
  lang: "es",
  country: "BR",
  stepIndex: 3,
  revision: 3,
  page: 0,
  options: [],
  ready: true,
  data: {
    costCenterId: "cost-1",
    availabilityAccountId: "account-1",
    description: "Compra de útiles",
    attachments: [{ fileId: "file-1", mimeType: "image/jpeg", messageId: 10 }],
  },
  ...overrides,
})

const validPurchaseResponse = (
  conceptStatus:
    "MATCHED" | "UNDEFINED" | "ERROR" | "NOT_EVALUATED" = "MATCHED",
  conceptId: string | null = "concept-1"
): GloriaAssistanceResponse => ({
  requestId: "session-1",
  operationType: "PURCHASE",
  status: "VALID",
  purchase: {
    purchaseDate: "2026-10-03",
    currency: "BRL",
    total: "160,31",
    tax: "0.00",
    items: [
      { name: "Item 1", quantity: "1", price: "20.00", total: "20.00" },
      { name: "Item 2", quantity: "1", price: "20.00", total: "20.00" },
      { name: "Item 3", quantity: "1", price: "20.00", total: "20.00" },
      { name: "Item 4", quantity: "1", price: "20.00", total: "20.00" },
      { name: "Item 5", quantity: "1", price: "20.00", total: "20.00" },
      { name: "Item 6", quantity: "1", price: "60.31", total: "60.31" },
    ],
  },
  issues: [],
  financialConcept: {
    financialConceptId: conceptId,
    status: conceptStatus,
  },
})

describe("Telegram Manual Financial Concept Selection", () => {
  describe("TelegramAssistanceJob classification behavior", () => {
    function createJobFixture(
      options: {
        assistanceResponse?: GloriaAssistanceResponse
        activeConcepts?: TelegramOption[]
        cached?: string | null
      } = {}
    ) {
      const messages: string[] = []
      const sentOptions: Array<{ text: string; keyboard: unknown }> = []
      const operations = new Map<string, TelegramPendingOperation>()
      const generate = jest.fn(
        async () => options.assistanceResponse ?? validPurchaseResponse()
      )
      const concepts = options.activeConcepts ?? [
        { id: "concept-1", label: "Compra operativa" },
        { id: "concept-2", label: "Material de oficina" },
      ]

      const pendingOperations: TelegramPendingOperationStore = {
        get: jest.fn(async (sessionId: string) => operations.get(sessionId)),
        save: jest.fn(async (operation: TelegramPendingOperation) => {
          operations.set(operation.sessionId, structuredClone(operation))
        }),
        run: jest.fn(async (sessionId, handler) => {
          await handler(operations.get(sessionId))
        }),
      }

      const cache = {
        get: jest.fn(async () => options.cached ?? null),
        set: jest.fn(async () => "OK"),
      }

      const bot = {
        sendTelegramMessage: jest.fn(
          async (_chatId: string, message: string) => {
            messages.push(message)
          }
        ),
        sendOptions: jest.fn(
          async (_chatId: string, text: string, keyboard: unknown) => {
            sentOptions.push({ text, keyboard })
            messages.push(text)
          }
        ),
        downloadFile: jest.fn(async () => ({
          mimeType: "image/jpeg",
          data: "BASE64_DATA",
        })),
      }

      const job = new TelegramAssistanceJob({
        bot,
        access: {
          resolve: jest.fn(async () => actor),
          can: jest.fn(async () => true),
        },
        catalogs: {
          list: jest.fn(async (_churchId, _action, step) => {
            if (step === "FINANCIAL_CONCEPT") return concepts
            if (step === "COST_CENTER")
              return [{ id: "cost-1", label: "Cost Center" }]
            if (step === "AVAILABILITY_ACCOUNT")
              return [{ id: "account-1", label: "Account" }]
            return [{ id: step + "-1", label: step }]
          }),
        },
        assistance: { generate },
        cache: cache as unknown as Pick<Redis, "get" | "set">,
        isFinalAttempt: jest.fn(async () => false),
        pendingOperations,
      })

      return {
        job,
        messages,
        sentOptions,
        operations,
        generate,
        pendingOperations,
        cache,
        bot,
      }
    }

    it("1. VALID + UNDEFINED requests manual selection and persists pending operation", async () => {
      const f = createJobFixture({
        assistanceResponse: validPurchaseResponse("UNDEFINED", null),
      })

      await f.job.handle(createSession())

      expect(f.operations.has("session-1")).toBe(true)
      const op = f.operations.get("session-1")!
      expect(op.status).toBe("PENDING")
      expect(op.operationType).toBe("PURCHASE")
      expect(op.churchId).toBe(actor.churchId)
      expect(op.userId).toBe(actor.userId)
      expect(op.costCenterId).toBe("cost-1")
      expect(op.availabilityAccountId).toBe("account-1")
      expect(op.description).toBe("Compra de útiles")
      expect(op.assistanceResponse.financialConcept?.status).toBe("UNDEFINED")
      expect(op.selectedFinancialConcept).toBeUndefined()

      expect(f.sentOptions.length).toBe(1)
      const prompt = f.sentOptions[0]!.text
      expect(prompt).toContain("Compra procesada correctamente")
      expect(prompt).toContain("Fecha: 03/10/2026")
      expect(prompt).toContain("Total: R$ 160,31")
      expect(prompt).toContain("Productos: 6")
      expect(prompt).toContain(
        "No pude identificar automáticamente el concepto financiero. Selecciona el concepto correspondiente."
      )

      // Buttons contain the active concepts and cancel
      const keyboard = f.sentOptions[0]!.keyboard as any[]
      expect(keyboard.some((row) => row[0].text === "Compra operativa")).toBe(
        true
      )
      expect(
        keyboard.some((row) => row[0].text === "Material de oficina")
      ).toBe(true)
      expect(keyboard.some((row) => row[0].text === "❌ Cancelar")).toBe(true)
    })

    it("2. VALID + ERROR requests manual selection and persists pending operation", async () => {
      const f = createJobFixture({
        assistanceResponse: validPurchaseResponse("ERROR", null),
      })

      await f.job.handle(createSession())

      expect(f.operations.has("session-1")).toBe(true)
      const op = f.operations.get("session-1")!
      expect(op.status).toBe("PENDING")
      expect(op.assistanceResponse.financialConcept?.status).toBe("ERROR")
      expect(f.sentOptions.length).toBe(1)
      expect(f.sentOptions[0]!.text).toContain(
        "No pude identificar automáticamente el concepto financiero"
      )
    })

    it("3. VALID + MATCHED maintains current behavior without regressions", async () => {
      const f = createJobFixture({
        assistanceResponse: validPurchaseResponse("MATCHED", "concept-1"),
      })

      await f.job.handle(createSession())

      expect(f.operations.has("session-1")).toBe(false)
      expect(f.sentOptions.length).toBe(0)
      expect(f.messages.length).toBe(1)
      expect(f.messages[0]).toContain("VALID")
      expect(f.messages[0]).toContain("Compra operativa (MATCHED)")
    })

    it("4. Invalid extractions maintain current behavior without manual prompt", async () => {
      for (const status of [
        "INVALID",
        "INCOMPLETE",
        "REVIEW_REQUIRED",
      ] as const) {
        const f = createJobFixture({
          assistanceResponse: {
            requestId: "session-1",
            operationType: "PURCHASE",
            status,
            purchase: null,
            issues: [
              { code: "CODE", field: "field", message: "Error message" },
            ],
            financialConcept: {
              financialConceptId: null,
              status: "NOT_EVALUATED",
            },
          },
        })

        await f.job.handle(createSession())

        expect(f.operations.has("session-1")).toBe(false)
        expect(f.sentOptions.length).toBe(0)
        expect(f.messages.at(-1)).toContain(status)
        expect(f.messages.at(-1)).toContain("NOT_EVALUATED")
      }
    })

    it("5. Catálogo sin conceptos disponibles before Assistance call notifies noConcepts", async () => {
      const f = createJobFixture({
        activeConcepts: [],
      })

      await f.job.handle(createSession())

      expect(f.operations.has("session-1")).toBe(false)
      expect(f.sentOptions.length).toBe(0)
      expect(f.messages.at(-1)).toBe(
        "No hay conceptos financieros de compra activos en esta iglesia. Configúralos en Glória Finance antes de registrar la compra."
      )
    })

    it("6. Reintento del worker después de una selección manual does not overwrite selection", async () => {
      const f = createJobFixture({
        assistanceResponse: validPurchaseResponse("UNDEFINED", null),
      })
      // Pre-populate with an already RESOLVED operation
      f.operations.set("session-1", {
        sessionId: "session-1",
        requestId: "session-1",
        operationType: "PURCHASE",
        churchId: actor.churchId,
        userId: actor.userId,
        chatId: actor.chatId,
        telegramUserId: actor.telegramUserId,
        costCenterId: "cost-1",
        availabilityAccountId: "account-1",
        description: "Compra",
        attachments: [],
        assistanceResponse: validPurchaseResponse("UNDEFINED", null),
        options: [{ id: "concept-1", label: "Compra operativa" }],
        selectedFinancialConcept: { id: "concept-1", name: "Compra operativa" },
        status: "RESOLVED",
        revision: 1,
        page: 0,
        createdAt: Date.now() - 1000,
        expiresAt: Date.now() + 10000,
      })

      await f.job.handle(createSession())

      // Selection must remain unchanged
      const op = f.operations.get("session-1")!
      expect(op.status).toBe("RESOLVED")
      expect(op.selectedFinancialConcept).toEqual({
        id: "concept-1",
        name: "Compra operativa",
      })
      // No prompt sent again
      expect(f.sentOptions.length).toBe(0)
    })

    it("7. Ausencia de nuevas llamadas a Gloria Assistance on retry when cached", async () => {
      const cachedResult = validPurchaseResponse("UNDEFINED", null)
      const f = createJobFixture({
        cached: JSON.stringify(cachedResult),
      })

      await f.job.handle(createSession())

      expect(f.generate).not.toHaveBeenCalled()
    })
  })

  describe("TelegramFlowService manual concept selection flow", () => {
    function createFlowFixture(
      options: {
        allowed?: boolean
        activeConcepts?: TelegramOption[]
        pendingOperation?: TelegramPendingOperation
      } = {}
    ) {
      let allowed = options.allowed ?? true
      let activeConcepts = options.activeConcepts ?? [
        { id: "c-1", label: "Concept 1" },
        { id: "c-2", label: "Concept 2" },
        { id: "c-3", label: "Concept 3" },
        { id: "c-4", label: "Concept 4" },
        { id: "c-5", label: "Concept 5" },
        { id: "c-6", label: "Concept 6" },
        { id: "c-7", label: "Concept 7" },
        { id: "c-8", label: "Concept 8" },
        { id: "c-9", label: "Concept 9" },
        { id: "c-10", label: "Concept 10" },
      ]
      const operations = new Map<string, TelegramPendingOperation>()
      if (options.pendingOperation) {
        operations.set(
          options.pendingOperation.sessionId,
          structuredClone(options.pendingOperation)
        )
      }

      const activeSession: { value?: TelegramSession } = { value: undefined }
      const messages: string[] = []
      const editedMarkups: Array<{ messageId: number; keyboard: unknown }> = []
      const answeredCallbacks: string[] = []

      const sessionStore: TelegramSessionStore = {
        async run(_actor, _id, handler) {
          await handler({
            read: async () =>
              activeSession.value && structuredClone(activeSession.value),
            save: async (next) => {
              activeSession.value = structuredClone(next)
            },
            clear: async () => {
              activeSession.value = undefined
            },
          })
        },
      }

      const pendingStore: TelegramPendingOperationStore = {
        async get(sessionId: string) {
          return operations.get(sessionId)
        },
        async save(op: TelegramPendingOperation) {
          operations.set(op.sessionId, structuredClone(op))
        },
        async run(sessionId: string, handler) {
          await handler(operations.get(sessionId))
        },
      }

      const bot: TelegramFlowBot = {
        sendMainMenu: jest.fn(async (input) => {
          messages.push(input.message)
        }),
        sendTelegramMessage: jest.fn(async (_chatId, msg) => {
          messages.push(msg)
        }),
        sendOptions: jest.fn(async (_chatId, msg) => {
          messages.push(msg)
        }),
        answerCallbackQuery: jest.fn(async (id) => {
          answeredCallbacks.push(id)
        }),
        editMessageReplyMarkup: jest.fn(
          async (_chatId, messageId, keyboard) => {
            editedMarkups.push({ messageId, keyboard })
          }
        ),
      }

      const service = new TelegramFlowService(
        sessionStore,
        {
          resolve: async () => actor,
          can: async () => allowed,
        },
        {
          resolve: async () => ({ lang: "es", country: "BR" }),
        },
        {
          list: async (_churchId, _action, step) => {
            if (step === "FINANCIAL_CONCEPT") return activeConcepts
            return [{ id: step + "-1", label: step }]
          },
        },
        bot,
        async () => {},
        pendingStore
      )

      let updateCount = 0
      const sendCallback = (
        data: string,
        overrides: Partial<TelegramEvent> = {}
      ) => {
        updateCount++
        return service.execute({
          chatId: actor.chatId,
          telegramUserId: actor.telegramUserId,
          lang: "es",
          updateId: updateCount,
          messageId: 100 + updateCount,
          callback: { id: "cb-" + updateCount, data },
          ...overrides,
        })
      }

      return {
        service,
        operations,
        activeSession,
        messages,
        editedMarkups,
        answeredCallbacks,
        sendCallback,
        setAllowed(value: boolean) {
          allowed = value
        },
        setActiveConcepts(concepts: TelegramOption[]) {
          activeConcepts = concepts
        },
      }
    }

    const createInitialPendingOperation = (
      sessionId = "session-1",
      overrides: Partial<TelegramPendingOperation> = {}
    ): TelegramPendingOperation => ({
      sessionId,
      requestId: sessionId,
      operationType: "PURCHASE",
      churchId: actor.churchId,
      userId: actor.userId,
      chatId: actor.chatId,
      telegramUserId: actor.telegramUserId,
      costCenterId: "cost-1",
      availabilityAccountId: "account-1",
      description: "Compra",
      attachments: [{ fileId: "f-1", mimeType: "image/jpeg", messageId: 1 }],
      assistanceResponse: validPurchaseResponse("UNDEFINED", null),
      options: [
        { id: "c-1", label: "Concept 1" },
        { id: "c-2", label: "Concept 2" },
        { id: "c-3", label: "Concept 3" },
        { id: "c-4", label: "Concept 4" },
        { id: "c-5", label: "Concept 5" },
        { id: "c-6", label: "Concept 6" },
        { id: "c-7", label: "Concept 7" },
        { id: "c-8", label: "Concept 8" },
        { id: "c-9", label: "Concept 9" },
        { id: "c-10", label: "Concept 10" },
      ],
      status: "PENDING",
      revision: 0,
      page: 0,
      createdAt: Date.now(),
      expiresAt: Date.now() + 172800 * 1000,
      ...overrides,
    })

    it("8. Selección exitosa resolves operation, invalidates buttons, and retains original response", async () => {
      const pending = createInitialPendingOperation()
      const f = createFlowFixture({ pendingOperation: pending })

      // User selects index 0 ("Concept 1")
      const cbData = pendingOperationCallbackData(pending, "0")
      await f.sendCallback(cbData)

      const op = f.operations.get("session-1")!
      expect(op.status).toBe("RESOLVED")
      expect(op.selectedFinancialConcept).toEqual({
        id: "c-1",
        name: "Concept 1",
      })
      // Original Gloria Assistance response is kept intact (UNDEFINED is not changed to MATCHED)
      expect(op.assistanceResponse.financialConcept?.status).toBe("UNDEFINED")

      // Previous buttons were invalidated
      expect(f.editedMarkups.length).toBe(1)
      expect(f.editedMarkups[0]!.keyboard).toEqual([])

      // Notified that purchase is ready to be recorded
      expect(f.messages.at(-1)).toContain(
        "Concepto financiero seleccionado: Concept 1"
      )
      expect(f.messages.at(-1)).toContain(
        "La compra está preparada para su registro"
      )
    })

    it("9. Paginación navigates forward and backward correctly", async () => {
      const pending = createInitialPendingOperation()
      const f = createFlowFixture({ pendingOperation: pending })

      // Navigate to next page
      await f.sendCallback(pendingOperationCallbackData(pending, "next"))

      let op = f.operations.get("session-1")!
      expect(op.page).toBe(1)
      expect(op.revision).toBe(1)
      expect(f.editedMarkups.length).toBe(1)
      const nextKeyboard = f.editedMarkups[0]!.keyboard as any[]
      // Page 1 should display items 8 and 9 (Concept 9 and 10)
      expect(nextKeyboard.some((row) => row[0].text === "Concept 9")).toBe(true)
      expect(nextKeyboard.some((row) => row[0].text === "Concept 10")).toBe(
        true
      )

      // Navigate back to previous page
      await f.sendCallback(pendingOperationCallbackData(op, "previous"))

      op = f.operations.get("session-1")!
      expect(op.page).toBe(0)
      expect(op.revision).toBe(2)
      const prevKeyboard = f.editedMarkups[1]!.keyboard as any[]
      expect(prevKeyboard.some((row) => row[0].text === "Concept 1")).toBe(true)
    })

    it("10. Cancelación cancels the operation and invalidates buttons", async () => {
      const pending = createInitialPendingOperation()
      const f = createFlowFixture({ pendingOperation: pending })

      await f.sendCallback(pendingOperationCallbackData(pending, "cancel"))

      const op = f.operations.get("session-1")!
      expect(op.status).toBe("CANCELLED")
      expect(f.editedMarkups.length).toBe(1)
      expect(f.editedMarkups[0]!.keyboard).toEqual([])
      expect(f.messages.at(-1)).toBe("Operación cancelada.")
    })

    it("11. Operación expirada returns expired message", async () => {
      const expiredPending = createInitialPendingOperation("session-1", {
        expiresAt: Date.now() - 1000,
      })
      const f = createFlowFixture({ pendingOperation: expiredPending })

      await f.sendCallback(pendingOperationCallbackData(expiredPending, "0"))

      expect(f.messages.at(-1)).toContain("Esta opción expiró")
      const op = f.operations.get("session-1")!
      expect(op.status).toBe("PENDING") // not resolved
    })

    it("12. Operación no existente returns expired message", async () => {
      const f = createFlowFixture()

      await f.sendCallback("c:unknown-session:0:0")

      expect(f.messages.at(-1)).toContain("Esta opción expiró")
    })

    it("13. Callback duplicado no debe modificar una operación ya resuelta o cancelada", async () => {
      const resolvedPending = createInitialPendingOperation("session-1", {
        status: "RESOLVED",
        selectedFinancialConcept: { id: "c-1", name: "Concept 1" },
      })
      const f = createFlowFixture({ pendingOperation: resolvedPending })

      await f.sendCallback(pendingOperationCallbackData(resolvedPending, "1"))

      const op = f.operations.get("session-1")!
      expect(op.status).toBe("RESOLVED")
      expect(op.selectedFinancialConcept?.id).toBe("c-1") // unchanged
      expect(f.editedMarkups.length).toBe(0)

      const cancelledPending = createInitialPendingOperation("session-2", {
        status: "CANCELLED",
      })
      f.operations.set("session-2", cancelledPending)

      await f.sendCallback(pendingOperationCallbackData(cancelledPending, "0"))

      const op2 = f.operations.get("session-2")!
      expect(op2.status).toBe("CANCELLED")
      expect(op2.selectedFinancialConcept).toBeUndefined()
    })

    it("14. Callback manipulado u obsoleto is safely ignored without modifying state", async () => {
      const pending = createInitialPendingOperation()
      const f = createFlowFixture({ pendingOperation: pending })

      // Obsolete revision: pending has revision 0, callback arrives with revision 5
      await f.sendCallback(`c:${pending.sessionId}:5:0`)
      let op = f.operations.get("session-1")!
      expect(op.status).toBe("PENDING")

      // Malformed format (less parts)
      await f.sendCallback(`c:${pending.sessionId}`)
      op = f.operations.get("session-1")!
      expect(op.status).toBe("PENDING")

      // Invalid value (not action, not index)
      await f.sendCallback(`c:${pending.sessionId}:0:invalid_action`)
      op = f.operations.get("session-1")!
      expect(op.status).toBe("PENDING")
    })

    it("15. Concepto desactivado refreshes catalog and does not resolve", async () => {
      const pending = createInitialPendingOperation()
      const f = createFlowFixture({ pendingOperation: pending })

      // Deactivate Concept 1 from the church catalog before selection
      f.setActiveConcepts([
        { id: "c-2", label: "Concept 2" },
        { id: "c-3", label: "Concept 3" },
      ])

      // User tries to select index 0 ("Concept 1" from previous options)
      await f.sendCallback(pendingOperationCallbackData(pending, "0"))

      const op = f.operations.get("session-1")!
      expect(op.status).toBe("PENDING")
      expect(op.selectedFinancialConcept).toBeUndefined()
      // Revision was incremented and options updated to active concepts
      expect(op.revision).toBe(1)
      expect(op.options.map((c) => c.id)).toEqual(["c-2", "c-3"])
    })

    it("15b. Catálogo sin conceptos disponibles during callback renders empty notice and cancel button", async () => {
      const pending = createInitialPendingOperation()
      const f = createFlowFixture({ pendingOperation: pending })

      // All concepts are deactivated
      f.setActiveConcepts([])

      // User clicks option index 0
      await f.sendCallback(pendingOperationCallbackData(pending, "0"))

      const op = f.operations.get("session-1")!
      expect(op.status).toBe("PENDING")
      expect(op.options.length).toBe(0)
      expect(f.editedMarkups.length).toBe(1)
      const keyboard = f.editedMarkups[0]!.keyboard as any[]
      expect(keyboard.length).toBe(1)
      expect(keyboard[0][0].text).toBe("❌ Cancelar")
    })

    it("16. Usuario sin permisos is rejected with forbidden message", async () => {
      const pending = createInitialPendingOperation()
      const f = createFlowFixture({ pendingOperation: pending })
      f.setAllowed(false) // Revoke user permissions

      await f.sendCallback(pendingOperationCallbackData(pending, "0"))

      const op = f.operations.get("session-1")!
      expect(op.status).toBe("PENDING")
      expect(f.messages.at(-1)).toBe(
        "No tienes permiso para realizar esta operación."
      )
    })

    it("17. Intento de acceso desde otra iglesia, usuario o chat is rejected", async () => {
      const pending = createInitialPendingOperation("session-1", {
        churchId: "other-church",
      })
      const f = createFlowFixture({ pendingOperation: pending })

      await f.sendCallback(pendingOperationCallbackData(pending, "0"))

      const op = f.operations.get("session-1")!
      expect(op.status).toBe("PENDING") // completely untouched
      // Did not send messages or reveal anything
      expect(f.messages.length).toBe(0)
    })

    it("18. Múltiples operaciones pendientes del mismo usuario do not overwrite each other and don't touch active session", async () => {
      const pending1 = createInitialPendingOperation("session-1")
      const pending2 = createInitialPendingOperation("session-2", {
        description: "Segunda compra",
      })

      const f = createFlowFixture({ pendingOperation: pending1 })
      f.operations.set("session-2", pending2)

      // User also has an active session in progress!
      f.activeSession.value = createSession({
        sessionId: "active-session",
        stepIndex: 1,
      })

      // Resolve session 1
      await f.sendCallback(pendingOperationCallbackData(pending1, "0"))

      expect(f.operations.get("session-1")!.status).toBe("RESOLVED")
      expect(f.operations.get("session-2")!.status).toBe("PENDING")
      // Active conversational session was not disturbed
      expect(f.activeSession.value?.sessionId).toBe("active-session")
      expect(f.activeSession.value?.stepIndex).toBe(1)
    })

    it("19. Selecciones concurrentes are serialized and safe", async () => {
      const pending = createInitialPendingOperation()
      const f = createFlowFixture({ pendingOperation: pending })

      // Send two callbacks for the same pending operation concurrently
      const p1 = f.sendCallback(pendingOperationCallbackData(pending, "0"))
      const p2 = f.sendCallback(pendingOperationCallbackData(pending, "1"))

      await Promise.all([p1, p2])

      const op = f.operations.get("session-1")!
      expect(op.status).toBe("RESOLVED")
      // Only one selection was made
      expect(op.selectedFinancialConcept).toBeDefined()
    })

    it("20. Callback data never exceeds 64 bytes", () => {
      const pending = createInitialPendingOperation()
      const cbIndex = pendingOperationCallbackData(pending, "99")
      const cbNext = pendingOperationCallbackData(pending, "next")
      const cbPrev = pendingOperationCallbackData(pending, "previous")
      const cbCancel = pendingOperationCallbackData(pending, "cancel")

      expect(Buffer.byteLength(cbIndex, "utf8")).toBeLessThanOrEqual(64)
      expect(Buffer.byteLength(cbNext, "utf8")).toBeLessThanOrEqual(64)
      expect(Buffer.byteLength(cbPrev, "utf8")).toBeLessThanOrEqual(64)
      expect(Buffer.byteLength(cbCancel, "utf8")).toBeLessThanOrEqual(64)
    })
  })
})
