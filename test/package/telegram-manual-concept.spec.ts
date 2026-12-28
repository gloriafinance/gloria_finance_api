import { describe, expect, it, jest } from "bun:test"
import { createHash } from "node:crypto"
import type Redis from "ioredis"
import { TelegramAssistanceJob } from "@/package/chatbot/jobs/TelegramAssistance.job"
import {
  TelegramFlowService,
  type TelegramFlowBot,
} from "@/package/chatbot/services/TelegramFlow.service"
import type { TelegramAssistanceCache } from "@/package/chatbot/services/TelegramAssistanceState"
import { telegramAssistanceStateKey } from "@/package/chatbot/services/TelegramAssistanceState"
import type { TelegramSessionStore } from "@/package/chatbot/services/TelegramSession.service"
import {
  TelegramPendingOperationService,
  pendingOperationCallbackData,
} from "@/package/chatbot/services/TelegramPendingOperation.service"
import type { TelegramPendingOperation } from "@/package/chatbot/types/TelegramPendingOperation.type"
import type {
  TelegramAction,
  TelegramActor,
  TelegramAssistanceJobData,
  TelegramEvent,
  TelegramOption,
  TelegramSession,
} from "@/package/chatbot/types/TelegramFlow.type"
import type { GloriaAssistanceResponse } from "@/package/chatbot/services/GloriaAssistance.client"
import { telegramFlowText } from "@/package/chatbot/localization/TelegramFlow.localization"

class FakeRedis {
  readonly values = new Map<string, string>()
  readonly ttls = new Map<string, number>()

  async set(
    key: string,
    value: string,
    mode?: string,
    ttl?: number,
    option?: string
  ) {
    if (option === "NX" && this.values.has(key)) return null
    this.values.set(key, value)
    if (mode && ttl !== undefined) {
      this.ttls.set(key, ttl)
    }
    return "OK"
  }

  async get(key: string) {
    return this.values.get(key) ?? null
  }

  async eval(script: string, _numKeys: number, ...args: string[]) {
    // REPLACE_STATE_CAS_LUA: compare-and-set with TTL
    if (script.includes("redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])")) {
      const [key, expected, next, ttl] = args
      if (this.values.get(key!) !== expected) return 0
      this.values.set(key!, next!)
      if (ttl) this.ttls.set(key!, Number(ttl))
      return 1
    }

    // MUTATE script: checks lock ownership AND key existence before writing
    if (script.includes("KEYS[2]")) {
      const [lock, target, token, value, ttl] = args
      if (this.values.get(lock!) !== token) return 0
      if (!this.values.has(target!)) return -1
      this.values.set(target!, value!)
      if (ttl) this.ttls.set(target!, Number(ttl))
      return 1
    }

    // CREATE_INITIAL script: atomic create-if-absent
    if (script.includes("'EXISTS'")) {
      const [key, value, ttl] = args
      if (this.values.has(key!)) return 0
      this.values.set(key!, value!)
      if (ttl) this.ttls.set(key!, Number(ttl))
      return 1
    }

    // RELEASE script: delete lock only if token matches
    const [lock, token] = args
    if (this.values.get(lock!) !== token) return 0
    this.values.delete(lock!)
    return 1
  }
}

const enableExpense = (action: TelegramAction) => action !== "INCOME"

const actor: TelegramActor = {
  churchId: "church-1",
  userId: "user-1",
  chatId: "100",
  telegramUserId: "100",
  memberId: "member-1",
}

const pendingKey = (sessionId: string) =>
  `telegram:pending_operation:${sessionId}`
const pendingLockKey = (sessionId: string) => `${pendingKey(sessionId)}:lock`

const incomeSessionKeyOf = (
  pending: Extract<TelegramPendingOperation, { operationType: "INCOME" }>
) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        pending.incomeMode,
        pending.incomeMode === "CASH" ? pending.receivedAmount : undefined,
        pending.incomeMode === "CASH" ? pending.receivedDate : undefined,
        pending.availabilityAccountId,
        pending.description,
        pending.attachments.map((a) => [
          a.fileId,
          a.messageId,
          a.mimeType,
          a.fileSize,
        ]),
      ])
    )
    .digest("hex")

const buildIncomeAssistanceState = (
  pending: Extract<TelegramPendingOperation, { operationType: "INCOME" }>,
  overrides: Record<string, unknown> = {}
) => ({
  version: 4,
  kind: "SUCCESS",
  result: pending.assistanceResponse,
  incomeSessionKey: incomeSessionKeyOf(pending),
  financialConcepts: pending.options.map((option) => ({
    financialConceptId: option.id,
    name: option.label,
  })),
  pendingOperation: pending,
  ...overrides,
  notification: {
    status: "PENDING",
    updatedAt: 0,
    churchId: pending.churchId,
    userId: pending.userId,
    chatId: pending.chatId,
    telegramUserId: pending.telegramUserId,
    ...(pending.memberId ? { memberId: pending.memberId } : {}),
    action: "INCOME",
    sessionId: pending.sessionId,
    correlationId: pending.sessionId,
    deliveryId: pending.requestId,
    lang: "es",
    deliveryType: "MANUAL_CONCEPT_PROMPT",
    message: "Selecciona un concepto",
  },
})

const incomeStateKey = (sessionId: string) =>
  telegramAssistanceStateKey({
    churchId: actor.churchId,
    userId: actor.userId,
    sessionId,
  })

const createSession = (
  overrides: Partial<TelegramAssistanceJobData> = {}
): TelegramAssistanceJobData => ({
  churchId: actor.churchId,
  userId: actor.userId,
  chatId: actor.chatId,
  telegramUserId: actor.telegramUserId,
  sessionId: "session-1",
  requestId: "erp-request-1",
  correlationId: "session-1",
  jobId: "telegram-assistance-registration-session-1",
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
    total: "160.31",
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

const defaultPendingOptions: TelegramOption[] = Array.from(
  { length: 10 },
  (_, index) => ({
    id: `c-${index + 1}`,
    label: `Concept ${index + 1}`,
  })
)

const validExpenseResponse = (
  conceptStatus:
    "MATCHED" | "UNDEFINED" | "ERROR" | "NOT_EVALUATED" = "UNDEFINED",
  conceptId: string | null = null
): GloriaAssistanceResponse => ({
  requestId: "session-1",
  operationType: "EXPENSE",
  status: "VALID",
  expense: {
    date: "2026-10-21",
    currency: "VES",
    amount: "1500.00",
  },
  issues: [],
  financialConcept: {
    financialConceptId: conceptId,
    status: conceptStatus,
  },
})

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
  options: defaultPendingOptions,
  status: "PENDING",
  revision: 0,
  page: 0,
  createdAt: Date.now(),
  expiresAt: Date.now() + 172800 * 1000,
  ...overrides,
})

const createInitialExpensePendingOperation = (
  sessionId = "session-1",
  overrides: Partial<
    Omit<TelegramPendingOperation, "operationType" | "assistanceResponse">
  > & { assistanceResponse?: GloriaAssistanceResponse } = {}
): TelegramPendingOperation =>
  ({
    sessionId,
    requestId: sessionId,
    operationType: "EXPENSE",
    churchId: actor.churchId,
    userId: actor.userId,
    chatId: actor.chatId,
    telegramUserId: actor.telegramUserId,
    costCenterId: "cost-1",
    availabilityAccountId: "account-1",
    description: "Combustible",
    attachments: [{ fileId: "f-1", mimeType: "image/jpeg", messageId: 1 }],
    assistanceResponse: validExpenseResponse() as never,
    options: defaultPendingOptions,
    status: "PENDING",
    revision: 0,
    page: 0,
    createdAt: Date.now(),
    expiresAt: Date.now() + 172800 * 1000,
    ...overrides,
  }) as TelegramPendingOperation

function pendingIncome(
  overrides: Partial<TelegramPendingOperation> = {}
): TelegramPendingOperation {
  const { costCenterId: _costCenterId, ...base } =
    createInitialExpensePendingOperation()
  return {
    ...base,
    memberId: actor.memberId,
    operationType: "INCOME",
    country: "BR",
    incomeMode: "CASH",
    receivedDate: "2026-01-10",
    receivedAmount: "200.00",
    attachments: [],
    assistanceResponse: {
      requestId: "session-1",
      operationType: "INCOME",
      status: "VALID",
      issues: [],
      financialConcept: { status: "UNDEFINED", financialConceptId: null },
    },
    ...overrides,
  } as TelegramPendingOperation
}

describe("Telegram Manual Financial Concept Selection", () => {
  describe("TelegramPendingOperationService atomic locking, ownership, and expiry", () => {
    const buildStore = () => {
      const redis = new FakeRedis()
      const service = new TelegramPendingOperationService(
        redis as unknown as Redis
      )
      return { redis, service }
    }

    it("prevents overwriting an existing operation during concurrent initial creation", async () => {
      const { service } = buildStore()
      const op1 = createInitialPendingOperation("session-1", {
        description: "Primera creación",
      })
      const op2 = createInitialPendingOperation("session-1", {
        description: "Sobrescritura concurrente",
      })

      const [first, second] = await Promise.all([
        service.create(op1),
        service.create(op2),
      ])

      expect([first, second].filter(Boolean).length).toBe(1)
      const stored = await service.get("session-1")
      expect(stored?.description).toBe(
        first ? "Primera creación" : "Sobrescritura concurrente"
      )
    })

    it("aborts write when lock ownership is lost during slow processing", async () => {
      const { redis, service } = buildStore()
      await service.create(createInitialPendingOperation())

      await expect(
        service.run("session-1", async (pending, save) => {
          expect(pending?.sessionId).toBe("session-1")
          // Lock expired and another worker acquired it
          redis.values.set(pendingLockKey("session-1"), "another-token")
          await save({ ...pending!, revision: 1 })
        })
      ).rejects.toThrow("Telegram pending operation lock expired")

      const stored = await service.get("session-1")
      expect(stored?.revision).toBe(0)
      // Must not delete the other worker's lock on finally
      expect(redis.values.get(pendingLockKey("session-1"))).toBe(
        "another-token"
      )
    })

    it("prevents overwriting a subsequent winner selection after losing lock ownership", async () => {
      const { redis, service } = buildStore()
      const initial = createInitialPendingOperation()
      await service.create(initial)

      await expect(
        service.run("session-1", async (pendingA, saveA) => {
          // Process B wins lock and resolves operation
          redis.values.set(pendingLockKey("session-1"), "token-b")
          redis.values.set(
            pendingKey("session-1"),
            JSON.stringify({
              ...initial,
              status: "RESOLVED",
              selectedFinancialConcept: {
                id: "winner",
                name: "Winner Concept",
              },
            })
          )

          // Process A wakes up and tries to overwrite with CANCELLED
          await saveA({ ...pendingA!, status: "CANCELLED" })
        })
      ).rejects.toThrow("Telegram pending operation lock expired")

      const stored = await service.get("session-1")
      expect(stored?.status).toBe("RESOLVED")
      expect(stored?.selectedFinancialConcept?.id).toBe("winner")
    })

    it("enforces mutual exclusion on concurrent selection vs cancellation", async () => {
      const { service } = buildStore()
      await service.create(createInitialPendingOperation())

      let markFirstStarted!: () => void
      const firstStarted = new Promise<void>((resolve) => {
        markFirstStarted = resolve
      })
      let allowFirstFinish!: () => void
      const holdFirst = new Promise<void>((resolve) => {
        allowFirstFinish = resolve
      })

      const selectionRun = service.run("session-1", async (op, save) => {
        markFirstStarted()
        await holdFirst
        op!.status = "RESOLVED"
        op!.selectedFinancialConcept = { id: "c-1", name: "Concept 1" }
        await save(op!)
      })

      await firstStarted

      const cancelRun = service.run("session-1", async (op, save) => {
        op!.status = "CANCELLED"
        await save(op!)
      })

      await expect(cancelRun).rejects.toThrow(
        "Telegram pending operation is busy"
      )

      allowFirstFinish()
      await selectionRun

      const stored = await service.get("session-1")
      expect(stored?.status).toBe("RESOLVED")
      expect(stored?.selectedFinancialConcept?.id).toBe("c-1")
    })

    it("refuses to save when operation expires by timestamp during processing", async () => {
      const { service } = buildStore()
      await service.create(createInitialPendingOperation())

      await expect(
        service.run("session-1", async (pending, save) => {
          await save({ ...pending!, expiresAt: Date.now() - 1000 })
        })
      ).rejects.toThrow("Telegram pending operation expired")
    })

    it("refuses to resurrect an operation whose Redis key expired during processing", async () => {
      const { redis, service } = buildStore()
      await service.create(createInitialPendingOperation())

      await expect(
        service.run("session-1", async (pending, save) => {
          // Simulate Redis TTL expiring the pending operation key mid-flight
          redis.values.delete(pendingKey("session-1"))
          await save({
            ...pending!,
            status: "RESOLVED",
            selectedFinancialConcept: { id: "c-1", name: "Concept 1" },
          })
        })
      ).rejects.toThrow("Telegram pending operation expired")

      expect(await service.get("session-1")).toBeUndefined()
    })
  })

  describe("TelegramAssistanceJob classification and recovery behavior", () => {
    function createJobFixture(
      options: {
        assistanceResponse?: GloriaAssistanceResponse
        activeConcepts?: TelegramOption[]
        cached?: string | null
        pendingOperation?: TelegramPendingOperation
        notifyError?: Error
        actionAvailable?: (action: TelegramAction) => boolean
      } = {}
    ) {
      const redis = new FakeRedis()
      const pendingOperations = new TelegramPendingOperationService(
        redis as unknown as Redis
      )
      if (options.pendingOperation) {
        redis.values.set(
          pendingKey(options.pendingOperation.sessionId),
          JSON.stringify(options.pendingOperation)
        )
        if (options.pendingOperation.operationType === "INCOME") {
          redis.values.set(
            incomeStateKey(options.pendingOperation.sessionId),
            JSON.stringify(buildIncomeAssistanceState(options.pendingOperation))
          )
        }
      }
      const messages: string[] = []
      const sentOptions: Array<{ text: string; keyboard: unknown }> = []
      const generate = jest.fn(
        async () => options.assistanceResponse ?? validPurchaseResponse()
      )
      const downloadFile = jest.fn(async () => ({
        mimeType: "image/jpeg",
        data: "BASE64_DATA",
      }))
      const concepts = options.activeConcepts ?? [
        { id: "concept-1", label: "Compra operativa" },
        { id: "concept-2", label: "Material de oficina" },
      ]
      let cachedValue = options.cached ?? null

      const cache = {
        get: jest.fn(async () => {
          if (cachedValue == null) return null
          try {
            const parsed = JSON.parse(cachedValue)
            if (parsed?.version === 4) return cachedValue
            const operationType =
              parsed.operationType === "EXPENSE" ? "EXPENSE" : "PURCHASE"
            const pendingOperation =
              operationType === "EXPENSE"
                ? createInitialExpensePendingOperation("session-1", {
                    requestId: parsed.requestId,
                    assistanceResponse: parsed,
                    options: concepts,
                  })
                : createInitialPendingOperation("session-1", {
                    requestId: parsed.requestId,
                    assistanceResponse: parsed,
                    options: concepts,
                  })
            const state = JSON.stringify({
              version: 4,
              kind: "SUCCESS",
              result: parsed,
              financialConcepts: concepts.map((concept) => ({
                financialConceptId: concept.id,
                name: concept.label,
              })),
              pendingOperation,
              notification: {
                status: "PENDING",
                updatedAt: 0,
                churchId: "church-1",
                userId: "user-1",
                chatId: "100",
                telegramUserId: "100",
                action: operationType,
                sessionId: "session-1",
                correlationId: "session-1",
                deliveryId: "assistance-1",
                lang: "es",
                deliveryType: "MANUAL_CONCEPT_PROMPT",
                message: "prompt",
              },
            })
            cachedValue = state
            return state
          } catch {
            return cachedValue
          }
        }),
        set: jest.fn(async (_key: string, value: string) => {
          cachedValue = value
          return "OK"
        }),
        eval: jest.fn(
          async (
            _script: string,
            _keyCount: number,
            _key: string,
            expectedRaw: string,
            nextRaw: string,
            _ttl: string
          ) => {
            if (cachedValue == null || cachedValue !== expectedRaw) return 0
            cachedValue = nextRaw
            return 1
          }
        ),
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
        downloadFile,
      }
      const notify = jest.fn(async (payload: { message: string }) => {
        if (options.notifyError) throw options.notifyError
        messages.push(payload.message)
        return { queued: false, confirmed: true }
      })
      const purchaseRegistration = {
        execute: jest.fn(async () => ({
          purchase: {},
          financialConceptName: "Compra operativa",
          costCenterName: "Cost Center",
          availabilityAccountName: "Account",
          currencySymbol: "R$",
        })),
      }
      const expenseRegistration = {
        execute: jest.fn(async () => ({
          financialRecord: {},
          financialConceptName: "Combustible",
          costCenterName: "Administración",
          availabilityAccountName: "Banco de Venezuela",
          currencySymbol: "Bs",
        })),
      }
      const isFinalAttempt = jest.fn(async () => false)
      const catalogs = {
        list: jest.fn(async (_churchId, _action, step) => {
          if (step === "FINANCIAL_CONCEPT") return concepts
          if (step === "COST_CENTER")
            return [{ id: "cost-1", label: "Cost Center" }]
          if (step === "AVAILABILITY_ACCOUNT")
            return [{ id: "account-1", label: "Account" }]
          return [{ id: step + "-1", label: step }]
        }),
      }

      const job = new TelegramAssistanceJob({
        bot,
        access: {
          resolve: jest.fn(async () => actor),
          can: jest.fn(async () => true),
        },
        catalogs,
        assistance: { generate },
        cache: cache as unknown as Pick<Redis, "get" | "set">,
        isFinalAttempt,
        notify,
        pendingOperations,
        purchaseRegistration,
        expenseRegistration,
        ...(options.actionAvailable
          ? { isActionAvailable: options.actionAvailable }
          : {}),
      })

      return {
        job,
        redis,
        messages,
        sentOptions,
        generate,
        downloadFile,
        pendingOperations,
        cache,
        bot,
        notify,
        purchaseRegistration,
        expenseRegistration,
        catalogs,
        isFinalAttempt,
      }
    }

    it("1. VALID + UNDEFINED requests manual selection and persists pending operation", async () => {
      const f = createJobFixture({
        assistanceResponse: validPurchaseResponse("UNDEFINED", null),
      })

      await f.job.handle(createSession())

      const stored = JSON.parse((await f.cache.get("state-key")) ?? "null")
      const op = stored.pendingOperation
      expect(op.status).toBe("PENDING")
      expect(op.operationType).toBe("PURCHASE")
      expect(op.churchId).toBe(actor.churchId)
      expect(op.userId).toBe(actor.userId)
      expect(op.costCenterId).toBe("cost-1")
      expect(op.availabilityAccountId).toBe("account-1")
      expect(op.description).toBe("Compra de útiles")
      expect(op.assistanceResponse.financialConcept?.status).toBe("UNDEFINED")
      expect(op.selectedFinancialConcept).toBeUndefined()

      expect(f.sentOptions.length).toBe(0)
      const prompt = f.messages.at(-1)!
      expect(prompt).toContain("Compra procesada correctamente")
      expect(prompt).toContain("Fecha: 03/10/2026")
      expect(prompt).toContain("Total: R$ 160.31")
      expect(prompt).toContain("Productos: 6")
      expect(prompt).toContain(
        "No pude identificar automáticamente el concepto financiero. Selecciona el concepto correspondiente."
      )
    })

    it("2. VALID + ERROR requests manual selection and persists pending operation", async () => {
      const f = createJobFixture({
        assistanceResponse: validPurchaseResponse("ERROR", null),
      })

      await f.job.handle(createSession())

      const stored = JSON.parse((await f.cache.get("state-key")) ?? "null")
      expect(stored.pendingOperation.status).toBe("PENDING")
      expect(
        stored.pendingOperation.assistanceResponse.financialConcept?.status
      ).toBe("ERROR")
      expect(f.sentOptions.length).toBe(0)
      expect(f.messages.at(-1)).toContain(
        "No pude identificar automáticamente el concepto financiero"
      )
    })

    it("3. VALID + MATCHED maintains current behavior without regressions", async () => {
      const f = createJobFixture({
        assistanceResponse: validPurchaseResponse("MATCHED", "concept-1"),
      })

      await f.job.handle(createSession())

      expect(await f.pendingOperations.get("session-1")).toBeUndefined()
      expect(f.sentOptions.length).toBe(0)
      expect(f.messages.length).toBe(1)
      expect(f.messages[0]).toContain("Compra registrada")
      expect(f.messages[0]).toContain("Compra operativa")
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

        expect(await f.pendingOperations.get("session-1")).toBeUndefined()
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

      expect(await f.pendingOperations.get("session-1")).toBeUndefined()
      expect(f.sentOptions.length).toBe(0)
      expect(f.messages.at(-1)).toBe(
        "No hay conceptos financieros de compra activos en esta iglesia. Configúralos en Glória Finance antes de registrar la compra."
      )
    })

    it("6. PENDING sin caché no descarga archivos ni invoca Assistance", async () => {
      const existingPending = createInitialPendingOperation("session-1", {
        page: 1,
        revision: 2,
      })
      const f = createJobFixture({
        cached: null,
        pendingOperation: existingPending,
      })

      await f.job.handle(createSession())

      expect(f.generate).not.toHaveBeenCalled()
      expect(f.downloadFile).not.toHaveBeenCalled()
      expect(f.sentOptions.length).toBe(0)

      const persisted = (await f.pendingOperations.get("session-1"))!
      expect(persisted.revision).toBe(2)
      expect(persisted.page).toBe(1)
      expect(persisted.options[8]!.label).toBe("Concept 9")
    })

    it("6b. Regresión: una operación pendiente evita una nueva extracción", async () => {
      const persistedOptions = [
        { id: "infra", label: "Infraestructura" },
        { id: "food", label: "Alimentación" },
      ]
      const existingPending = createInitialPendingOperation("session-1", {
        revision: 1,
        page: 0,
        options: persistedOptions,
      })
      // Simulate the church catalog changing order between the original prompt and the retry
      const f = createJobFixture({
        cached: null,
        pendingOperation: existingPending,
        activeConcepts: [
          { id: "food", label: "Alimentación" },
          { id: "infra", label: "Infraestructura" },
        ],
      })

      await f.job.handle(createSession())

      expect(f.generate).not.toHaveBeenCalled()
      expect(f.sentOptions.length).toBe(0)

      // Persisted mapping remains the source of truth and was not rewritten
      const persisted = (await f.pendingOperations.get("session-1"))!
      expect(persisted.revision).toBe(1)
      expect(persisted.options).toEqual(persistedOptions)
      expect(persisted.options[0]!.label).toBe("Infraestructura")
    })

    it("7. RESOLVED sin caché de extracción falla explícitamente sin invocar Assistance", async () => {
      const existingResolved = createInitialPendingOperation("session-1", {
        status: "RESOLVED",
        revision: 1,
        selectedFinancialConcept: {
          id: "concept-1",
          name: "Compra operativa",
        },
      })
      const f = createJobFixture({
        cached: null,
        pendingOperation: existingResolved,
      })

      await expect(f.job.handle(createSession())).rejects.toThrow(
        "Manual purchase registration data expired"
      )

      expect(f.generate).not.toHaveBeenCalled()
      expect(f.downloadFile).not.toHaveBeenCalled()
      expect(f.sentOptions.length).toBe(0)
      const op = await f.pendingOperations.get("session-1")
      expect(op?.status).toBe("RESOLVED")
      expect(op?.selectedFinancialConcept?.id).toBe("concept-1")
    })

    it("8. CANCELLED sin caché de extracción finaliza sin reactivar ni invocar Assistance", async () => {
      const existingCancelled = createInitialPendingOperation("session-1", {
        status: "CANCELLED",
        revision: 1,
      })
      const f = createJobFixture({
        cached: null,
        pendingOperation: existingCancelled,
      })

      await f.job.handle(createSession())

      expect(f.generate).not.toHaveBeenCalled()
      expect(f.downloadFile).not.toHaveBeenCalled()
      expect(f.sentOptions.length).toBe(0)
      const op = await f.pendingOperations.get("session-1")
      expect(op?.status).toBe("CANCELLED")
    })

    it("9. Propaga fallo de Telegram durante reintento con caché sin sustituir por notificación genérica", async () => {
      const cachedResult = validPurchaseResponse("UNDEFINED", null)
      const f = createJobFixture({
        cached: JSON.stringify(cachedResult),
        notifyError: new Error("Telegram delivery timeout"),
      })

      await expect(f.job.handle(createSession())).rejects.toThrow(
        "Telegram delivery timeout"
      )
      expect(f.generate).not.toHaveBeenCalled()
      expect(f.bot.sendTelegramMessage).not.toHaveBeenCalled()
    })

    it("10. Propaga fallo de Redis durante reintento con caché sin sustituir por notificación genérica", async () => {
      const cachedResult = validPurchaseResponse("UNDEFINED", null)
      const f = createJobFixture({
        cached: JSON.stringify(cachedResult),
        notifyError: new Error("Redis write timeout"),
      })

      await expect(f.job.handle(createSession())).rejects.toThrow(
        "Redis write timeout"
      )
      expect(f.generate).not.toHaveBeenCalled()
      expect(f.bot.sendTelegramMessage).not.toHaveBeenCalled()
    })

    it("11. JSON corrupto en caché notifica un fallo definitivo sin reintentar Assistance", async () => {
      const f = createJobFixture({
        cached: "{invalid-json",
      })
      f.isFinalAttempt.mockResolvedValueOnce(true)

      await expect(f.job.handle(createSession())).rejects.toThrow(
        "Telegram Assistance recovery failed"
      )

      expect(f.generate).not.toHaveBeenCalled()
      expect(f.messages.at(-1)).toContain("Verifica el movimiento")
    })

    it("11b. EXPENSE VALID + UNDEFINED/ERROR requests manual concept selection", async () => {
      for (const status of ["UNDEFINED", "ERROR"] as const) {
        const f = createJobFixture({
          actionAvailable: enableExpense,
          assistanceResponse: validExpenseResponse(status, null),
          activeConcepts: [
            { id: "c-1", label: "Combustible" },
            { id: "c-2", label: "Mantenimiento" },
          ],
        })

        await f.job.handle(
          createSession({
            action: "EXPENSE",
            data: {
              costCenterId: "cost-1",
              availabilityAccountId: "account-1",
              description: "Combustible",
              attachments: [
                { fileId: "f-1", mimeType: "image/jpeg", messageId: 1 },
              ],
            },
          })
        )

        const stored = JSON.parse((await f.cache.get("state-key"))!)
        const op = stored.pendingOperation
        expect(op.status).toBe("PENDING")
        expect(op.operationType).toBe("EXPENSE")
        expect(op.assistanceResponse.operationType).toBe("EXPENSE")
        expect(op.assistanceResponse.financialConcept.status).toBe(status)
        expect(op.options).toEqual([
          { id: "c-1", label: "Combustible" },
          { id: "c-2", label: "Mantenimiento" },
        ])
        expect(stored.notification.action).toBe("EXPENSE")
        expect(stored.notification.deliveryType).toBe("MANUAL_CONCEPT_PROMPT")
        expect(stored.notification.message).toContain(
          "Comprobante de gasto procesado"
        )
        expect(stored.notification.message).toContain("21/10/2026")
        expect(stored.notification.message).toContain(
          "Importe documental: 1500.00 VES"
        )
        expect(stored.notification.message.toLowerCase()).not.toContain(
          "compra"
        )
        expect(f.expenseRegistration.execute).not.toHaveBeenCalled()
        expect(f.purchaseRegistration.execute).not.toHaveBeenCalled()
      }
    })

    it("11c. EXPENSE VALID + MATCHED auto-registers only with the expense service", async () => {
      const f = createJobFixture({
        actionAvailable: enableExpense,
        assistanceResponse: validExpenseResponse("MATCHED", "c-1"),
        activeConcepts: [{ id: "c-1", label: "Combustible" }],
      })

      await f.job.handle(
        createSession({
          action: "EXPENSE",
          data: {
            costCenterId: "cost-1",
            availabilityAccountId: "account-1",
            description: "Combustible",
            attachments: [
              { fileId: "f-1", mimeType: "image/jpeg", messageId: 1 },
            ],
          },
        })
      )

      expect(f.expenseRegistration.execute).toHaveBeenCalledTimes(1)
      expect(f.purchaseRegistration.execute).not.toHaveBeenCalled()
      expect(f.messages.at(-1)).toContain("Gasto registrado correctamente")
      expect(f.messages.at(-1)).toContain("Fecha: 21/10/2026")
      expect(f.messages.at(-1)).toContain("Importe: Bs 1500.00")
      expect(f.messages.at(-1)).toContain("Concepto: Combustible")
    })

    it("11d. EXPENSE manual continuation reuses cached extraction and selected concept", async () => {
      const resolved = createInitialExpensePendingOperation("session-1", {
        status: "RESOLVED",
        revision: 1,
        selectedFinancialConcept: { id: "c-1", name: "Combustible" },
      })
      const f = createJobFixture({
        actionAvailable: enableExpense,
        cached: JSON.stringify(validExpenseResponse("UNDEFINED", null)),
        pendingOperation: resolved,
        activeConcepts: [
          { id: "c-1", label: "Combustible" },
          { id: "c-2", label: "Mantenimiento" },
        ],
      })

      await f.job.handle(
        createSession({
          action: "EXPENSE",
          jobId: "telegram-expense-registration-session-1",
          data: {
            costCenterId: "cost-1",
            availabilityAccountId: "account-1",
            financialConceptId: "c-1",
            description: "Combustible",
            attachments: [
              { fileId: "f-1", mimeType: "image/jpeg", messageId: 1 },
            ],
          },
        })
      )

      expect(f.generate).not.toHaveBeenCalled()
      expect(f.downloadFile).not.toHaveBeenCalled()
      expect(f.expenseRegistration.execute).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "EXPENSE",
          selectedFinancialConceptId: "c-1",
          response: validExpenseResponse("UNDEFINED", null),
        })
      )
      expect(f.purchaseRegistration.execute).not.toHaveBeenCalled()
      expect(f.messages.at(-1)).toContain("Gasto registrado correctamente")
    })

    it("11e. EXPENSE manual continuation without cache expires without calling Assistance", async () => {
      const resolved = createInitialExpensePendingOperation("session-1", {
        status: "RESOLVED",
        revision: 1,
        selectedFinancialConcept: { id: "c-1", name: "Combustible" },
      })
      const f = createJobFixture({
        actionAvailable: enableExpense,
        cached: null,
        pendingOperation: resolved,
      })

      await expect(
        f.job.handle(
          createSession({
            action: "EXPENSE",
            jobId: "telegram-expense-registration-session-1",
            data: {
              costCenterId: "cost-1",
              availabilityAccountId: "account-1",
              financialConceptId: "c-1",
              description: "Combustible",
              attachments: [
                { fileId: "f-1", mimeType: "image/jpeg", messageId: 1 },
              ],
            },
          })
        )
      ).rejects.toThrow("Manual expense registration data expired")

      expect(f.generate).not.toHaveBeenCalled()
      expect(f.downloadFile).not.toHaveBeenCalled()
      expect(f.expenseRegistration.execute).not.toHaveBeenCalled()
      expect((await f.pendingOperations.get("session-1"))?.status).toBe(
        "RESOLVED"
      )
    })

    it("11f. EXPENSE manual continuation with corrupt cache fails definitively without calling Assistance", async () => {
      const f = createJobFixture({
        actionAvailable: enableExpense,
        cached: "{invalid-json",
      })
      f.isFinalAttempt.mockResolvedValueOnce(true)

      await expect(
        f.job.handle(
          createSession({
            action: "EXPENSE",
            jobId: "telegram-expense-registration-session-1",
            data: {
              costCenterId: "cost-1",
              availabilityAccountId: "account-1",
              financialConceptId: "c-1",
              description: "Combustible",
              attachments: [
                { fileId: "f-1", mimeType: "image/jpeg", messageId: 1 },
              ],
            },
          })
        )
      ).rejects.toThrow("Telegram Assistance recovery failed")

      expect(f.generate).not.toHaveBeenCalled()
      expect(f.downloadFile).not.toHaveBeenCalled()
      expect(f.messages.at(-1)).toContain(
        "No se pudo confirmar el registro del gasto"
      )
    })

    it("11g. Rejects continuation, action and pending operation type mismatches", async () => {
      const f = createJobFixture({ actionAvailable: enableExpense })
      await expect(
        f.job.handle(
          createSession({
            action: "EXPENSE",
            jobId: "telegram-purchase-registration-session-1",
          })
        )
      ).rejects.toThrow()
      expect(f.generate).not.toHaveBeenCalled()
      expect(f.expenseRegistration.execute).not.toHaveBeenCalled()
      expect(f.purchaseRegistration.execute).not.toHaveBeenCalled()

      const pendingMismatch = createJobFixture({
        actionAvailable: enableExpense,
        pendingOperation: createInitialPendingOperation("session-1"),
      })
      await expect(
        pendingMismatch.job.handle(createSession({ action: "EXPENSE" }))
      ).rejects.toThrow()
      expect(pendingMismatch.generate).not.toHaveBeenCalled()
      expect(pendingMismatch.expenseRegistration.execute).not.toHaveBeenCalled()
      expect(
        pendingMismatch.purchaseRegistration.execute
      ).not.toHaveBeenCalled()
    })
  })

  describe("TelegramFlowService manual concept selection, recovery, and concurrency", () => {
    function createFlowFixture(
      options: {
        allowed?: boolean
        activeConcepts?: TelegramOption[]
        pendingOperation?: TelegramPendingOperation
        seedPending?: boolean
        onCatalogList?: () => Promise<void>
        dispatchPurchaseRegistration?: (
          operation: TelegramPendingOperation,
          lang: string
        ) => Promise<void>
        actionAvailable?: (action: TelegramAction) => boolean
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

      const redis = new FakeRedis()
      const pendingStore = new TelegramPendingOperationService(
        redis as unknown as Redis
      )
      if (options.pendingOperation) {
        if (options.seedPending !== false) {
          redis.values.set(
            pendingKey(options.pendingOperation.sessionId),
            JSON.stringify(options.pendingOperation)
          )
        }
        if (options.pendingOperation.operationType === "INCOME") {
          redis.values.set(
            incomeStateKey(options.pendingOperation.sessionId),
            JSON.stringify(buildIncomeAssistanceState(options.pendingOperation))
          )
        }
      }

      const activeSession: { value?: TelegramSession } = { value: undefined }
      const messages: string[] = []
      const sentOptions: Array<{ text: string; keyboard: unknown }> = []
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

      const bot: TelegramFlowBot = {
        downloadFile: jest.fn(async () => {
          throw new Error("Unexpected attachment download")
        }),
        sendMainMenu: jest.fn(async (input) => {
          messages.push(input.message)
        }),
        sendTelegramMessage: jest.fn(async (_chatId, msg) => {
          messages.push(msg)
        }),
        sendOptions: jest.fn(async (_chatId, msg, keyboard) => {
          sentOptions.push({ text: msg, keyboard })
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
      const dispatchPurchaseRegistration =
        options.dispatchPurchaseRegistration ?? (async () => undefined)
      const catalogCalls: Array<{
        churchId: string
        action: string
        step: string
      }> = []

      const service = new TelegramFlowService(
        sessionStore,
        {
          resolve: async () => actor,
          can: async () => allowed,
        },
        {
          resolve: async () => ({
            lang: "es",
            country: "BR",
            timezone: "America/Sao_Paulo",
          }),
        },
        {
          list: async (churchId, action, step) => {
            catalogCalls.push({ churchId, action, step })
            if (options.onCatalogList) await options.onCatalogList()
            if (step === "FINANCIAL_CONCEPT") return activeConcepts
            return [{ id: step + "-1", label: step }]
          },
        },
        bot,
        async () => {},
        pendingStore,
        dispatchPurchaseRegistration,
        options.actionAvailable,
        redis as unknown as TelegramAssistanceCache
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
        redis,
        pendingStore,
        assistanceStateKey: incomeStateKey,
        buildIncomeAssistanceState,
        activeSession,
        messages,
        sentOptions,
        editedMarkups,
        answeredCallbacks,
        sendCallback,
        bot,
        setAllowed(value: boolean) {
          allowed = value
        },
        setActiveConcepts(concepts: TelegramOption[]) {
          activeConcepts = concepts
        },
        dispatchPurchaseRegistration,
        catalogCalls,
      }
    }

    it("12. Selección exitosa resolves operation, invalidates buttons, and retains original response", async () => {
      const pending = createInitialPendingOperation()
      const dispatchPurchaseRegistration = jest.fn(async () => undefined)
      const f = createFlowFixture({
        pendingOperation: pending,
        dispatchPurchaseRegistration,
      })

      await f.sendCallback(pendingOperationCallbackData(pending, "0"))

      const op = (await f.pendingStore.get("session-1"))!
      expect(op.status).toBe("RESOLVED")
      expect(op.selectedFinancialConcept).toEqual({
        id: "c-1",
        name: "Concept 1",
      })
      expect(op.assistanceResponse.financialConcept?.status).toBe("UNDEFINED")
      expect(f.editedMarkups.length).toBe(1)
      expect(f.editedMarkups[0]!.keyboard).toEqual([])
      expect(f.messages.at(-1)).toContain(
        "Concepto financiero seleccionado: Concept 1"
      )
      expect(f.messages.at(-1)).toContain(
        "La continuación del registro fue enviada para procesamiento"
      )
      expect(dispatchPurchaseRegistration).toHaveBeenCalledWith(
        expect.objectContaining({ status: "RESOLVED" }),
        "es"
      )
    })

    it("12c. Recupera el encolado si falla después de persistir la selección", async () => {
      const pending = createInitialPendingOperation()
      const dispatchPurchaseRegistration = jest
        .fn<
          (operation: TelegramPendingOperation, lang: string) => Promise<void>
        >()
        .mockRejectedValueOnce(new Error("queue unavailable"))
        .mockResolvedValueOnce(undefined)
      const f = createFlowFixture({
        pendingOperation: pending,
        dispatchPurchaseRegistration,
      })
      const callback = pendingOperationCallbackData(pending, "0")

      await expect(f.sendCallback(callback)).rejects.toThrow(
        "queue unavailable"
      )
      expect((await f.pendingStore.get("session-1"))?.status).toBe("RESOLVED")
      expect(f.editedMarkups).toHaveLength(0)

      await f.sendCallback(callback)

      expect(dispatchPurchaseRegistration).toHaveBeenCalledTimes(2)
      expect(f.editedMarkups).toHaveLength(1)
      expect(f.messages.at(-1)).toContain(
        "Concepto financiero seleccionado: Concept 1"
      )
    })

    it("12b. Regresión: catálogo reordenado durante la selección resuelve exactamente el concepto mostrado", async () => {
      const persistedOptions = [
        { id: "infra", label: "Infraestructura" },
        { id: "food", label: "Alimentación" },
      ]
      const pending = createInitialPendingOperation("session-1", {
        revision: 1,
        page: 0,
        options: persistedOptions,
      })
      const f = createFlowFixture({
        pendingOperation: pending,
        // Catalog order flipped since the keyboard was rendered
        activeConcepts: [
          { id: "food", label: "Alimentación" },
          { id: "infra", label: "Infraestructura" },
        ],
      })

      // Index 0 button shown to the user is "Infraestructura"
      await f.sendCallback(pendingOperationCallbackData(pending, "0"))

      const op = (await f.pendingStore.get("session-1"))!
      expect(op.status).toBe("RESOLVED")
      expect(op.selectedFinancialConcept).toEqual({
        id: "infra",
        name: "Infraestructura",
      })
      expect(f.messages.at(-1)).toContain(
        "Concepto financiero seleccionado: Infraestructura"
      )
    })

    it("13. Paginación navigates forward and backward correctly", async () => {
      const pending = createInitialPendingOperation()
      const f = createFlowFixture({ pendingOperation: pending })

      await f.sendCallback(pendingOperationCallbackData(pending, "next"))

      let op = (await f.pendingStore.get("session-1"))!
      expect(op.page).toBe(1)
      expect(op.revision).toBe(1)
      expect(f.editedMarkups.length).toBe(1)
      const nextKeyboard = f.editedMarkups[0]!.keyboard as any[]
      expect(nextKeyboard.some((row) => row[0].text === "Concept 9")).toBe(true)
      expect(nextKeyboard.some((row) => row[0].text === "Concept 10")).toBe(
        true
      )

      await f.sendCallback(pendingOperationCallbackData(op, "previous"))

      op = (await f.pendingStore.get("session-1"))!
      expect(op.page).toBe(0)
      expect(op.revision).toBe(2)
      const prevKeyboard = f.editedMarkups[1]!.keyboard as any[]
      expect(prevKeyboard.some((row) => row[0].text === "Concept 1")).toBe(true)
    })

    it("14. Fallo simultáneo de editMessageReplyMarkup y sendOptions en paginación se recupera mediante callback obsoleto", async () => {
      const pending = createInitialPendingOperation()
      const f = createFlowFixture({ pendingOperation: pending })

      ;(
        f.bot.editMessageReplyMarkup as unknown as jest.Mock<any>
      ).mockRejectedValueOnce(new Error("Telegram editMessage failed"))
      ;(f.bot.sendOptions as unknown as jest.Mock<any>).mockRejectedValueOnce(
        new Error("Telegram sendOptions failed")
      )

      // Pagination saves revision 1 / page 1, then both Telegram delivery calls fail
      await expect(
        f.sendCallback(pendingOperationCallbackData(pending, "next"))
      ).rejects.toThrow("Telegram sendOptions failed")

      let op = (await f.pendingStore.get("session-1"))!
      expect(op.page).toBe(1)
      expect(op.revision).toBe(1)

      // Telegram recovers: user clicks an old button (rev 0, cancel) from the stale keyboard
      await f.sendCallback(pendingOperationCallbackData(pending, "cancel"))

      // Obsolete action "cancel" must NOT be executed; persisted state remains PENDING page 1 rev 1
      op = (await f.pendingStore.get("session-1"))!
      expect(op.status).toBe("PENDING")
      expect(op.page).toBe(1)
      expect(op.revision).toBe(1)

      // Persisted keyboard (page 1, rev 1) was delivered for recovery
      expect(f.editedMarkups.length).toBe(1)
      const recoveredKeyboard = f.editedMarkups[0]!.keyboard as any[]
      expect(recoveredKeyboard.some((r) => r[0].text === "Concept 9")).toBe(
        true
      )
      expect(recoveredKeyboard[0][0].callback_data).toBe("c:session-1:1:8")
    })

    it("15. Fallo simultáneo de editMessageReplyMarkup y sendOptions al refrescar catálogo inactivo se recupera con callback obsoleto", async () => {
      const pending = createInitialPendingOperation()
      const f = createFlowFixture({ pendingOperation: pending })
      f.setActiveConcepts([
        { id: "c-2", label: "Concept 2" },
        { id: "c-3", label: "Concept 3" },
      ])

      ;(
        f.bot.editMessageReplyMarkup as unknown as jest.Mock<any>
      ).mockRejectedValueOnce(new Error("Telegram edit failed"))
      ;(f.bot.sendOptions as unknown as jest.Mock<any>).mockRejectedValueOnce(
        new Error("Telegram sendOptions failed")
      )

      // Selecting deactivated c-1 updates options to [c-2, c-3] and increments revision to 1, then delivery fails
      await expect(
        f.sendCallback(pendingOperationCallbackData(pending, "0"))
      ).rejects.toThrow("Telegram sendOptions failed")

      let op = (await f.pendingStore.get("session-1"))!
      expect(op.status).toBe("PENDING")
      expect(op.revision).toBe(1)
      expect(op.options.map((c) => c.id)).toEqual(["c-2", "c-3"])

      // User clicks old button rev 0 index 0 -> must NOT select c-2, must deliver updated keyboard (rev 1)
      await f.sendCallback(pendingOperationCallbackData(pending, "0"))

      op = (await f.pendingStore.get("session-1"))!
      expect(op.status).toBe("PENDING")
      expect(op.selectedFinancialConcept).toBeUndefined()
      expect(f.editedMarkups.length).toBe(1)
      const recoveredKeyboard = f.editedMarkups[0]!.keyboard as any[]
      expect(recoveredKeyboard[0][0].text).toBe("Concept 2")
      expect(recoveredKeyboard[0][0].callback_data).toBe("c:session-1:1:0")
    })

    it("15b. No ofrece conceptos agregados después de la extracción", async () => {
      const pending = createInitialPendingOperation()
      const f = createFlowFixture({
        pendingOperation: pending,
        activeConcepts: [
          { id: "c-11", label: "Concept 11 agregado" },
          { id: "c-1", label: "Concept 1" },
        ],
      })

      await f.sendCallback(pendingOperationCallbackData(pending, "next"))

      const updated = (await f.pendingStore.get("session-1"))!
      expect(updated.options.map((option) => option.id)).toEqual(["c-1"])
      expect(updated.options).not.toContainEqual(
        expect.objectContaining({ id: "c-11" })
      )
    })

    it("16. Callback obsoleto revalida permisos y rechaza si fueron revocados", async () => {
      const pending = createInitialPendingOperation("session-1", {
        page: 1,
        revision: 2,
      })
      const f = createFlowFixture({ pendingOperation: pending, allowed: false })

      await f.sendCallback(`c:${pending.sessionId}:0:0`)

      expect(f.editedMarkups.length).toBe(0)
      expect(f.messages.at(-1)).toBe(
        "No tienes permiso para realizar esta operación."
      )
    })

    it("17. Recuperación de confirmación en operación RESOLVED cuando falló la notificación original sin repetir transición", async () => {
      const pending = createInitialPendingOperation()
      const f = createFlowFixture({ pendingOperation: pending })

      ;(
        f.bot.sendTelegramMessage as unknown as jest.Mock<any>
      ).mockRejectedValueOnce(new Error("Telegram network failure"))

      await expect(
        f.sendCallback(pendingOperationCallbackData(pending, "0"))
      ).rejects.toThrow("Telegram network failure")

      const persistedBefore = (await f.pendingStore.get("session-1"))!
      expect(persistedBefore.status).toBe("RESOLVED")
      expect(persistedBefore.selectedFinancialConcept?.id).toBe("c-1")

      // User clicks again (even a different button "1") -> recovers confirmation without mutating selection
      await f.sendCallback(pendingOperationCallbackData(pending, "1"))

      const persistedAfter = (await f.pendingStore.get("session-1"))!
      expect(persistedAfter.status).toBe("RESOLVED")
      expect(persistedAfter.selectedFinancialConcept?.id).toBe("c-1")
      expect(persistedAfter.updatedAt).toBe(persistedBefore.updatedAt)
      expect(f.messages.at(-1)).toContain(
        "Concepto financiero seleccionado: Concept 1"
      )
    })

    it("18. Recuperación de confirmación en operación CANCELLED cuando falló la notificación original sin repetir transición", async () => {
      const pending = createInitialPendingOperation()
      const f = createFlowFixture({ pendingOperation: pending })

      ;(
        f.bot.sendTelegramMessage as unknown as jest.Mock<any>
      ).mockRejectedValueOnce(new Error("Telegram network failure"))

      await expect(
        f.sendCallback(pendingOperationCallbackData(pending, "cancel"))
      ).rejects.toThrow("Telegram network failure")

      const persistedBefore = (await f.pendingStore.get("session-1"))!
      expect(persistedBefore.status).toBe("CANCELLED")

      // User clicks option "0" on old keyboard -> recovers cancellation confirmation without resolving
      await f.sendCallback(pendingOperationCallbackData(pending, "0"))

      const persistedAfter = (await f.pendingStore.get("session-1"))!
      expect(persistedAfter.status).toBe("CANCELLED")
      expect(persistedAfter.selectedFinancialConcept).toBeUndefined()
      expect(persistedAfter.updatedAt).toBe(persistedBefore.updatedAt)
      expect(f.messages.at(-1)).toBe("Operación cancelada.")
    })

    it("19. Pérdida de bloqueo durante consulta lenta en TelegramFlowService impide sobrescribir selección ganadora", async () => {
      const pending = createInitialPendingOperation()
      let slowLookupStarted!: () => void
      const started = new Promise<void>((resolve) => {
        slowLookupStarted = resolve
      })
      let releaseSlowLookup!: () => void
      const holdSlowLookup = new Promise<void>((resolve) => {
        releaseSlowLookup = resolve
      })

      let callCount = 0
      const f = createFlowFixture({
        pendingOperation: pending,
        onCatalogList: async () => {
          callCount++
          if (callCount === 1) {
            slowLookupStarted()
            await holdSlowLookup
          }
        },
      })

      // First callback starts selecting c-1 and stalls on catalogs.list
      const slowSelection = f.sendCallback(
        pendingOperationCallbackData(pending, "0")
      )
      await started

      // Lock expires in Redis, allowing a second callback to win and select c-2
      f.redis.values.delete(pendingLockKey("session-1"))
      await f.sendCallback(pendingOperationCallbackData(pending, "1"))

      const winnerState = (await f.pendingStore.get("session-1"))!
      expect(winnerState.status).toBe("RESOLVED")
      expect(winnerState.selectedFinancialConcept?.id).toBe("c-2")

      // First callback resumes and attempts to save c-1 -> MUST fail and NOT overwrite c-2
      releaseSlowLookup()
      await expect(slowSelection).rejects.toThrow(
        "Telegram pending operation lock expired"
      )

      const finalState = (await f.pendingStore.get("session-1"))!
      expect(finalState.status).toBe("RESOLVED")
      expect(finalState.selectedFinancialConcept?.id).toBe("c-2")
    })

    it("20. Selección y cancelación concurrentes en TelegramFlowService garantizan exclusión mutua real", async () => {
      const pending = createInitialPendingOperation()
      let selectionAcquiredLock!: () => void
      const lockAcquired = new Promise<void>((resolve) => {
        selectionAcquiredLock = resolve
      })
      let allowSelectionFinish!: () => void
      const holdSelection = new Promise<void>((resolve) => {
        allowSelectionFinish = resolve
      })

      const f = createFlowFixture({
        pendingOperation: pending,
        onCatalogList: async () => {
          selectionAcquiredLock()
          await holdSelection
        },
      })

      const selectionPromise = f.sendCallback(
        pendingOperationCallbackData(pending, "0")
      )
      await lockAcquired

      // Concurrent cancellation while selection holds the lock MUST be rejected
      await expect(
        f.sendCallback(pendingOperationCallbackData(pending, "cancel"))
      ).rejects.toThrow("Telegram pending operation is busy")

      allowSelectionFinish()
      await selectionPromise

      const stored = (await f.pendingStore.get("session-1"))!
      expect(stored.status).toBe("RESOLVED")
      expect(stored.selectedFinancialConcept?.id).toBe("c-1")
    })

    it("21. Cancelación cancels the operation and invalidates buttons", async () => {
      const pending = createInitialPendingOperation()
      const f = createFlowFixture({ pendingOperation: pending })

      await f.sendCallback(pendingOperationCallbackData(pending, "cancel"))

      const op = (await f.pendingStore.get("session-1"))!
      expect(op.status).toBe("CANCELLED")
      expect(f.editedMarkups.length).toBe(1)
      expect(f.editedMarkups[0]!.keyboard).toEqual([])
      expect(f.messages.at(-1)).toBe("Operación cancelada.")
    })

    it("22. Operación expirada o inexistente returns expired message", async () => {
      const expiredPending = createInitialPendingOperation("session-1", {
        expiresAt: Date.now() - 1000,
      })
      const f = createFlowFixture({ pendingOperation: expiredPending })

      await f.sendCallback(pendingOperationCallbackData(expiredPending, "0"))

      expect(f.messages.at(-1)).toContain("Esta opción expiró")
      const op = (await f.pendingStore.get("session-1"))!
      expect(op.status).toBe("PENDING")

      await f.sendCallback("c:unknown-session:0:0")
      expect(f.messages.at(-1)).toContain("Esta opción expiró")
    })

    it("23. Callback manipulado (revisión futura o acción inválida) es ignorado sin modificar estado", async () => {
      const pending = createInitialPendingOperation()
      const f = createFlowFixture({ pendingOperation: pending })

      await f.sendCallback(`c:${pending.sessionId}:5:0`)
      await f.sendCallback(`c:${pending.sessionId}:0:invalid_action`)
      await f.sendCallback(`c:${pending.sessionId}:abc:0`)

      const op = (await f.pendingStore.get("session-1"))!
      expect(op.status).toBe("PENDING")
      expect(f.editedMarkups.length).toBe(0)
      expect(f.messages.length).toBe(0)
    })

    it("24. Concepto desactivado refreshes catalog and does not resolve", async () => {
      const pending = createInitialPendingOperation()
      const f = createFlowFixture({ pendingOperation: pending })

      f.setActiveConcepts([
        { id: "c-2", label: "Concept 2" },
        { id: "c-3", label: "Concept 3" },
      ])

      await f.sendCallback(pendingOperationCallbackData(pending, "0"))

      const op = (await f.pendingStore.get("session-1"))!
      expect(op.status).toBe("PENDING")
      expect(op.selectedFinancialConcept).toBeUndefined()
      expect(op.revision).toBe(1)
      expect(op.options.map((c) => c.id)).toEqual(["c-2", "c-3"])
    })

    it("25. Catálogo sin conceptos disponibles during callback renders empty notice and cancel button", async () => {
      const pending = createInitialPendingOperation()
      const f = createFlowFixture({ pendingOperation: pending })

      f.setActiveConcepts([])

      await f.sendCallback(pendingOperationCallbackData(pending, "0"))

      const op = (await f.pendingStore.get("session-1"))!
      expect(op.status).toBe("PENDING")
      expect(op.options.length).toBe(0)
      expect(f.editedMarkups.length).toBe(1)
      const keyboard = f.editedMarkups[0]!.keyboard as any[]
      expect(keyboard.length).toBe(1)
      expect(keyboard[0][0].text).toBe("❌ Cancelar")
    })

    it("26. Intento de acceso desde otra iglesia, usuario o chat is rejected", async () => {
      const pending = createInitialPendingOperation("session-1", {
        churchId: "other-church",
      })
      const f = createFlowFixture({ pendingOperation: pending })

      await f.sendCallback(pendingOperationCallbackData(pending, "0"))

      const op = (await f.pendingStore.get("session-1"))!
      expect(op.status).toBe("PENDING")
      expect(f.messages.length).toBe(0)
    })

    it("26b. Callback with a different Telegram identity is rejected without changing the purchase", async () => {
      const pending = createInitialPendingOperation("session-1", {
        telegramUserId: "999",
      })
      const f = createFlowFixture({ pendingOperation: pending })

      await f.sendCallback(pendingOperationCallbackData(pending, "0"))

      const op = (await f.pendingStore.get("session-1"))!
      expect(op.status).toBe("PENDING")
      expect(op.selectedFinancialConcept).toBeUndefined()
      expect(f.messages).toHaveLength(0)
    })

    it("27. Múltiples operaciones pendientes del mismo usuario coexisten sin interferir con la sesión activa", async () => {
      const pending1 = createInitialPendingOperation("session-1")
      const pending2 = createInitialPendingOperation("session-2", {
        description: "Segunda compra",
      })

      const f = createFlowFixture({ pendingOperation: pending1 })
      f.redis.values.set(pendingKey("session-2"), JSON.stringify(pending2))

      f.activeSession.value = createSession({
        sessionId: "active-session",
        stepIndex: 1,
      })

      await f.sendCallback(pendingOperationCallbackData(pending1, "0"))

      expect((await f.pendingStore.get("session-1"))!.status).toBe("RESOLVED")
      expect((await f.pendingStore.get("session-2"))!.status).toBe("PENDING")
      expect(f.activeSession.value?.sessionId).toBe("active-session")
      expect(f.activeSession.value?.stepIndex).toBe(1)
    })

    it("27b. EXPENSE selection reuses the manual callback flow with the EXPENSE catalog", async () => {
      const pending = createInitialExpensePendingOperation()
      const dispatchPurchaseRegistration = jest.fn(async () => undefined)
      const f = createFlowFixture({
        pendingOperation: pending,
        dispatchPurchaseRegistration,
        actionAvailable: enableExpense,
      })

      await f.sendCallback(pendingOperationCallbackData(pending, "0"))

      const op = (await f.pendingStore.get("session-1"))!
      expect(op.status).toBe("RESOLVED")
      expect(op.operationType).toBe("EXPENSE")
      expect(op.selectedFinancialConcept).toEqual({
        id: "c-1",
        name: "Concept 1",
      })
      expect(op.assistanceResponse.operationType).toBe("EXPENSE")
      expect(f.catalogCalls).toContainEqual({
        churchId: actor.churchId,
        action: "EXPENSE",
        step: "FINANCIAL_CONCEPT",
      })
      expect(dispatchPurchaseRegistration).toHaveBeenCalledWith(
        expect.objectContaining({
          operationType: "EXPENSE",
          status: "RESOLVED",
        }),
        "es"
      )
      expect(f.messages.at(-1)).toContain(
        "Concepto financiero seleccionado: Concept 1"
      )
    })

    it("INCOME verifies availability, expiry, permission and original active catalog", async () => {
      for (const scenario of [
        "disabled",
        "expired",
        "revoked",
        "deactivated",
      ]) {
        const pending = pendingIncome()
        if (scenario === "expired") pending.expiresAt = Date.now() - 1
        const dispatch = jest.fn(async () => undefined)
        const f = createFlowFixture({
          pendingOperation: pending,
          allowed: scenario !== "revoked",
          actionAvailable: () => scenario !== "disabled",
          dispatchPurchaseRegistration: dispatch,
          activeConcepts: [
            { id: "new", label: "Nuevo" },
            { id: "c-2", label: "Oferta" },
          ],
        })
        await f.sendCallback(pendingOperationCallbackData(pending, "0"))
        expect(dispatch).not.toHaveBeenCalled()
        const current = await f.pendingStore.get("session-1")
        expect(current?.status).toBe("PENDING")
        if (scenario === "expired")
          expect(f.messages.at(-1)).toBe(telegramFlowText("es").expired)
        if (scenario === "deactivated")
          expect(current?.options).toEqual([{ id: "c-2", label: "Oferta" }])
      }
    })

    it("INCOME preserves the original catalog after deactivation and accepts another active selection", async () => {
      const pending = pendingIncome()
      const dispatch = jest.fn(async () => undefined)
      const f = createFlowFixture({
        pendingOperation: pending,
        dispatchPurchaseRegistration: dispatch,
        actionAvailable: () => true,
        activeConcepts: [
          { id: "c-2", label: "Concept 2" },
          { id: "c-3", label: "Concept 3" },
        ],
      })

      await f.sendCallback(pendingOperationCallbackData(pending, "0"))
      const refreshed = (await f.pendingStore.get("session-1"))!
      expect(refreshed.status).toBe("PENDING")
      expect(refreshed.options.map((option) => option.id)).toEqual([
        "c-2",
        "c-3",
      ])

      await f.sendCallback(pendingOperationCallbackData(refreshed, "0"))

      expect(dispatch).toHaveBeenCalledTimes(1)
      expect(
        (await f.pendingStore.get("session-1"))?.selectedFinancialConcept
      ).toEqual({
        id: "c-2",
        name: "Concept 2",
      })
      const state = JSON.parse(
        (await f.redis.get(incomeStateKey("session-1")))!
      )
      expect(
        state.financialConcepts.map(
          (concept: any) => concept.financialConceptId
        )
      ).toEqual(pending.options.map((option) => option.id))
      expect(
        state.pendingOperation.options.map((option: any) => option.id)
      ).toEqual(pending.options.map((option) => option.id))
    })

    it("INCOME accepts a reordered active catalog while mapping the shown concept", async () => {
      const pending = pendingIncome({
        options: [
          { id: "c-1", label: "Concept 1" },
          { id: "c-2", label: "Concept 2" },
          { id: "c-3", label: "Concept 3" },
        ],
      })
      const dispatch = jest.fn(async () => undefined)
      const f = createFlowFixture({
        pendingOperation: pending,
        dispatchPurchaseRegistration: dispatch,
        actionAvailable: () => true,
        activeConcepts: [
          { id: "c-3", label: "Concept 3" },
          { id: "c-1", label: "Concept 1" },
          { id: "c-2", label: "Concept 2" },
        ],
      })

      await f.sendCallback(pendingOperationCallbackData(pending, "0"))

      expect(dispatch).toHaveBeenCalledTimes(1)
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          selectedFinancialConcept: { id: "c-1", name: "Concept 1" },
          options: [
            { id: "c-1", label: "Concept 1" },
            { id: "c-2", label: "Concept 2" },
            { id: "c-3", label: "Concept 3" },
          ],
        }),
        "es"
      )
      const state = JSON.parse(
        (await f.redis.get(incomeStateKey("session-1")))!
      )
      expect(
        state.pendingOperation.options.map((option: any) => option.id)
      ).toEqual(["c-1", "c-2", "c-3"])
    })

    it("INCOME recovers an expired RESOLVED selection and dispatches once", async () => {
      const pending = pendingIncome({
        status: "RESOLVED",
        revision: 1,
        selectedFinancialConcept: { id: "c-1", name: "Concept 1" },
        expiresAt: Date.now() - 1,
      })
      const dispatch = jest.fn(async () => undefined)
      const f = createFlowFixture({
        pendingOperation: pending,
        dispatchPurchaseRegistration: dispatch,
        actionAvailable: () => true,
      })

      await f.sendCallback(pendingOperationCallbackData(pending, "0"))

      expect(dispatch).toHaveBeenCalledTimes(1)
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          status: "RESOLVED",
          selectedFinancialConcept: { id: "c-1", name: "Concept 1" },
        }),
        "es"
      )
      expect(f.bot.downloadFile).not.toHaveBeenCalled()
      expect((await f.pendingStore.get("session-1"))?.status).toBe("RESOLVED")
      const state = JSON.parse(
        (await f.redis.get(incomeStateKey("session-1")))!
      )
      expect(state.pendingOperation).toMatchObject({
        status: "RESOLVED",
        selectedFinancialConcept: { id: "c-1", name: "Concept 1" },
      })
    })

    it("INCOME recovers an expired RESOLVED selection from cached evidence when the pending key is gone", async () => {
      const pending = pendingIncome({
        status: "RESOLVED",
        revision: 1,
        selectedFinancialConcept: { id: "c-1", name: "Concept 1" },
        expiresAt: Date.now() - 1,
      })
      const dispatch = jest.fn(async () => undefined)
      const f = createFlowFixture({
        pendingOperation: pending,
        seedPending: false,
        dispatchPurchaseRegistration: dispatch,
        actionAvailable: () => true,
      })

      await f.sendCallback(pendingOperationCallbackData(pending, "0"))

      expect(dispatch).toHaveBeenCalledTimes(1)
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          status: "RESOLVED",
          selectedFinancialConcept: { id: "c-1", name: "Concept 1" },
        }),
        "es"
      )
      expect(await f.pendingStore.get("session-1")).toBeUndefined()
      expect(f.bot.downloadFile).not.toHaveBeenCalled()
      expect(f.messages.at(-1)).toContain(
        "Concepto financiero seleccionado: Concept 1"
      )
    })

    it("INCOME does not recover cached evidence without permission or action availability", async () => {
      for (const scenario of ["revoked", "disabled"] as const) {
        const pending = pendingIncome({
          status: "RESOLVED",
          revision: 1,
          selectedFinancialConcept: { id: "c-1", name: "Concept 1" },
        })
        const dispatch = jest.fn(async () => undefined)
        const f = createFlowFixture({
          pendingOperation: pending,
          seedPending: false,
          dispatchPurchaseRegistration: dispatch,
          allowed: scenario !== "revoked",
          actionAvailable: () => scenario !== "disabled",
        })

        await f.sendCallback(pendingOperationCallbackData(pending, "0"))

        expect(dispatch).not.toHaveBeenCalled()
        expect(await f.pendingStore.get("session-1")).toBeUndefined()
        expect(f.messages.at(-1)).toBe(
          scenario === "revoked"
            ? telegramFlowText("es").forbidden
            : telegramFlowText("es").notAvailable
        )
      }
    })

    it.each([
      [
        "notification correlation mismatch",
        (state: any) => {
          state.notification.correlationId = "other-session"
        },
      ],
      [
        "selected concept outside the original catalog",
        (state: any) => {
          state.pendingOperation.selectedFinancialConcept = {
            id: "c-999",
            name: "Fantasma",
          }
        },
      ],
      [
        "pending catalog mismatch",
        (state: any) => {
          state.financialConcepts = [
            { financialConceptId: "c-2", name: "Concept 2" },
          ]
        },
      ],
    ])(
      "INCOME rejects cached evidence with %s and never dispatches",
      async (_label, tamper) => {
        const pending = pendingIncome({
          status: "RESOLVED",
          revision: 1,
          selectedFinancialConcept: { id: "c-1", name: "Concept 1" },
        })
        const dispatch = jest.fn(async () => undefined)
        const f = createFlowFixture({
          pendingOperation: pending,
          seedPending: false,
          dispatchPurchaseRegistration: dispatch,
          actionAvailable: () => true,
        })
        const state = JSON.parse(
          (await f.redis.get(incomeStateKey("session-1")))!
        )
        tamper(state)
        await f.redis.set(incomeStateKey("session-1"), JSON.stringify(state))

        await f.sendCallback(pendingOperationCallbackData(pending, "0"))

        expect(dispatch).not.toHaveBeenCalled()
        expect(f.messages.at(-1)).toBe(telegramFlowText("es").expired)
        expect(await f.pendingStore.get("session-1")).toBeUndefined()
      }
    )
    it("INCOME ignores stale callbacks and cannot reactivate cancelled selections", async () => {
      const op = pendingIncome({ revision: 1 })
      const dispatch = jest.fn(async () => undefined)
      const f = createFlowFixture({
        pendingOperation: op,
        dispatchPurchaseRegistration: dispatch,
        actionAvailable: () => true,
      })
      await f.sendCallback("c:session-1:0:0")
      expect((await f.pendingStore.get("session-1"))?.status).toBe("PENDING")
      await f.sendCallback("c:session-1:1:cancel")
      await f.sendCallback("c:session-1:1:0")
      expect((await f.pendingStore.get("session-1"))?.status).toBe("CANCELLED")
      expect(dispatch).not.toHaveBeenCalled()
      const state = JSON.parse(
        (await f.redis.get(incomeStateKey("session-1")))!
      )
      expect(state.pendingOperation.status).toBe("PENDING")
    })
    it.each(["EXPENSE", "INCOME"])(
      "%s recovers enqueue failure without reselecting",
      async (action) => {
        const pending =
          action === "INCOME"
            ? pendingIncome()
            : createInitialExpensePendingOperation()
        const dispatchPurchaseRegistration = jest
          .fn<
            (operation: TelegramPendingOperation, lang: string) => Promise<void>
          >()
          .mockRejectedValueOnce(new Error("queue unavailable"))
          .mockResolvedValueOnce(undefined)
        const f = createFlowFixture({
          pendingOperation: pending,
          dispatchPurchaseRegistration,
          actionAvailable: () => true,
        })
        const callback = pendingOperationCallbackData(pending, "0")

        await expect(f.sendCallback(callback)).rejects.toThrow(
          "queue unavailable"
        )
        const resolved = (await f.pendingStore.get("session-1"))!
        expect(resolved.status).toBe("RESOLVED")
        expect(resolved.selectedFinancialConcept).toEqual({
          id: "c-1",
          name: "Concept 1",
        })

        await f.sendCallback(pendingOperationCallbackData(pending, "1"))

        const afterRecovery = (await f.pendingStore.get("session-1"))!
        expect(afterRecovery.status).toBe("RESOLVED")
        expect(afterRecovery.selectedFinancialConcept).toEqual({
          id: "c-1",
          name: "Concept 1",
        })
        expect(dispatchPurchaseRegistration).toHaveBeenCalledTimes(2)
        expect(f.messages.at(-1)).toContain(
          "Concepto financiero seleccionado: Concept 1"
        )
      }
    )

    it("27c. EXPENSE manual selection maps the shown concept after reordering and hides newly added concepts", async () => {
      const persistedOptions = [
        { id: "infra", label: "Combustible" },
        { id: "food", label: "Mantenimiento" },
      ]
      const pending = createInitialExpensePendingOperation("session-1", {
        revision: 1,
        page: 0,
        options: persistedOptions,
      })
      const f = createFlowFixture({
        pendingOperation: pending,
        actionAvailable: enableExpense,
        activeConcepts: [
          { id: "new-concept", label: "Nuevo" },
          { id: "food", label: "Mantenimiento" },
          { id: "infra", label: "Combustible" },
        ],
      })

      await f.sendCallback(pendingOperationCallbackData(pending, "0"))

      const op = (await f.pendingStore.get("session-1"))!
      expect(op.status).toBe("RESOLVED")
      expect(op.selectedFinancialConcept).toEqual({
        id: "infra",
        name: "Combustible",
      })
      expect(op.options).toEqual(persistedOptions)
      expect(f.messages.at(-1)).toContain(
        "Concepto financiero seleccionado: Combustible"
      )
    })

    it("27d. EXPENSE deactivated concepts refresh only the original active options", async () => {
      const pending = createInitialExpensePendingOperation("session-1", {
        options: [
          { id: "c-1", label: "Combustible" },
          { id: "c-2", label: "Mantenimiento" },
        ],
      })
      const f = createFlowFixture({
        pendingOperation: pending,
        actionAvailable: enableExpense,
        activeConcepts: [
          { id: "new-concept", label: "Nuevo" },
          { id: "c-2", label: "Mantenimiento" },
        ],
      })

      await f.sendCallback(pendingOperationCallbackData(pending, "0"))

      const op = (await f.pendingStore.get("session-1"))!
      expect(op.status).toBe("PENDING")
      expect(op.selectedFinancialConcept).toBeUndefined()
      expect(op.options).toEqual([{ id: "c-2", label: "Mantenimiento" }])
      expect(op.page).toBe(0)
      expect(op.revision).toBe(1)
      expect(f.catalogCalls.at(-1)?.action).toBe("EXPENSE")
    })

    it("27e. EXPENSE callback rejects revoked permission, wrong identity and expired operations", async () => {
      const pending = createInitialExpensePendingOperation()
      const revoked = createFlowFixture({
        pendingOperation: pending,
        actionAvailable: enableExpense,
        allowed: false,
      })
      await revoked.sendCallback(pendingOperationCallbackData(pending, "0"))
      expect((await revoked.pendingStore.get("session-1"))?.status).toBe(
        "PENDING"
      )
      expect(revoked.messages.at(-1)).toBe(
        "No tienes permiso para realizar esta operación."
      )

      const otherChurch = createInitialExpensePendingOperation("session-1", {
        churchId: "other-church",
      })
      const mismatch = createFlowFixture({
        pendingOperation: otherChurch,
        actionAvailable: enableExpense,
      })
      await mismatch.sendCallback(
        pendingOperationCallbackData(otherChurch, "0")
      )
      expect((await mismatch.pendingStore.get("session-1"))?.status).toBe(
        "PENDING"
      )
      expect(mismatch.messages).toHaveLength(0)

      const otherTelegramUser = createInitialExpensePendingOperation(
        "session-1",
        { telegramUserId: "999" }
      )
      const telegramMismatch = createFlowFixture({
        pendingOperation: otherTelegramUser,
        actionAvailable: enableExpense,
      })
      await telegramMismatch.sendCallback(
        pendingOperationCallbackData(otherTelegramUser, "0")
      )
      expect(
        (await telegramMismatch.pendingStore.get("session-1"))?.status
      ).toBe("PENDING")
      expect(telegramMismatch.messages).toHaveLength(0)

      const expired = createInitialExpensePendingOperation("session-1", {
        expiresAt: Date.now() - 1,
      })
      const expiredFlow = createFlowFixture({
        pendingOperation: expired,
        actionAvailable: enableExpense,
      })
      await expiredFlow.sendCallback(pendingOperationCallbackData(expired, "0"))
      expect(expiredFlow.messages.at(-1)).toContain("Esta opción expiró")
      expect((await expiredFlow.pendingStore.get("session-1"))?.status).toBe(
        "PENDING"
      )
    })

    it("27f. EXPENSE cancel never reactivates and EXPENSE manual prompt avoids purchase wording", async () => {
      const pending = createInitialExpensePendingOperation()
      const canceled = createFlowFixture({
        pendingOperation: pending,
        actionAvailable: enableExpense,
      })
      await canceled.sendCallback(
        pendingOperationCallbackData(pending, "cancel")
      )
      expect((await canceled.pendingStore.get("session-1"))?.status).toBe(
        "CANCELLED"
      )
      expect(canceled.messages.at(-1)).toBe("Operación cancelada.")

      const active = createInitialExpensePendingOperation("session-1")
      const promptFlow = createFlowFixture({
        pendingOperation: active,
        actionAvailable: enableExpense,
      })
      await promptFlow.sendCallback(`c:${active.sessionId}:9:0`)
      expect((await promptFlow.pendingStore.get("session-1"))?.status).toBe(
        "PENDING"
      )

      const stalePending = createInitialExpensePendingOperation("session-1", {
        page: 1,
        revision: 2,
      })
      const staleFlow = createFlowFixture({
        pendingOperation: stalePending,
        actionAvailable: enableExpense,
      })
      ;(
        staleFlow.bot.editMessageReplyMarkup as unknown as jest.Mock<any>
      ).mockRejectedValueOnce(new Error("edit failed"))
      await staleFlow.sendCallback(`c:${stalePending.sessionId}:0:0`)
      expect(staleFlow.sentOptions.at(-1)?.text).toContain(
        "Comprobante de gasto procesado"
      )
      expect(staleFlow.sentOptions.at(-1)?.text).toContain(
        "Selecciona el concepto financiero correspondiente."
      )
      expect(staleFlow.sentOptions.at(-1)?.text.toLowerCase()).not.toContain(
        "compra"
      )
    })

    it("28. Callback data never exceeds 64 bytes", () => {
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
