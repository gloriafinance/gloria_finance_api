import { describe, expect, it, jest } from "bun:test"
import { Job } from "bullmq"
import type { MinimalQueue } from "bullmq"
import {
  buildTelegramAssistanceJobId,
  buildTelegramIncomeRegistrationJobId,
  buildTelegramExpenseRegistrationJobId,
  buildTelegramPurchaseRegistrationJobId,
  dispatchTelegramRegistration,
} from "@/package/chatbot/services/TelegramFlow.factory"
import type { TelegramPendingOperation } from "@/package/chatbot/types/TelegramPendingOperation.type"
import {
  buildTelegramAssistanceNotificationJobId,
  dispatchTelegramNotification,
} from "@/package/chatbot/services/TelegramNotificationDispatcher"
import { QueueRegistry } from "@/package/queue/infrastructure/QueueRegistry"

class BullMqJobValidationProbe extends Job {
  validateJobOptions(): void {
    this.validateOptions(this.asJSON())
  }
}

const queue = {
  name: "telegram-test",
  qualifiedName: "bull:telegram-test",
  opts: {},
  toKey: (type: string) => `bull:telegram-test:${type}`,
  backend: undefined,
} as unknown as MinimalQueue

function expectBullMqJobIdToBeValid(jobId: string): void {
  const job = new BullMqJobValidationProbe(
    queue,
    "TelegramTestJob",
    {},
    {
      jobId,
    }
  )
  job.validateJobOptions()
}

function expensePendingOperation(): TelegramPendingOperation {
  return {
    sessionId: "session-1",
    requestId: "assistance-expense-1",
    operationType: "EXPENSE",
    churchId: "church-1",
    userId: "user-1",
    chatId: "100",
    telegramUserId: "100",
    costCenterId: "cost-1",
    availabilityAccountId: "account-1",
    description: "Combustible",
    attachments: [{ fileId: "file-1", mimeType: "image/jpeg", messageId: 1 }],
    assistanceResponse: {
      requestId: "assistance-expense-1",
      operationType: "EXPENSE",
      status: "VALID",
      expense: { date: "2026-10-21", currency: "VES", amount: "1500.00" },
      issues: [],
      financialConcept: {
        financialConceptId: null,
        status: "UNDEFINED",
      },
    },
    options: [{ id: "concept-expense", label: "Combustible" }],
    selectedFinancialConcept: { id: "concept-expense", name: "Combustible" },
    status: "RESOLVED",
    revision: 1,
    page: 0,
    createdAt: 1,
    expiresAt: 172800001,
  }
}

describe("Telegram BullMQ job IDs", () => {
  it("queues only authorized resolved CASH continuations with stable identity", async () => {
    const { costCenterId, ...base } = expensePendingOperation()
    const operation: TelegramPendingOperation = {
      ...base,
      operationType: "INCOME",
      requestId: "ai",
      incomeMode: "CASH",
      country: "BR",
      receivedAmount: "200.00",
      receivedDate: "2026-01-01",
      attachments: [],
      expiresAt: Date.now() + 60000,
      assistanceResponse: {
        operationType: "INCOME",
        requestId: "ai",
        issues: [],
        status: "VALID",
        financialConcept: { status: "ERROR", financialConceptId: null },
      },
    }
    const add = jest.fn(async () => undefined)
    const spy = jest
      .spyOn(QueueRegistry.getInstance(), "getQueue")
      .mockReturnValue({ add, getJob: async () => undefined } as never)
    try {
      await expect(
        dispatchTelegramRegistration(operation, "es", () => false)
      ).rejects.toThrow()
      expect(spy).not.toHaveBeenCalled()
      await dispatchTelegramRegistration(operation, "es", () => true)
      const id = buildTelegramIncomeRegistrationJobId(operation.sessionId)
      expect(id).toBe("telegram-income-registration-session-1")
      expectBullMqJobIdToBeValid(id)
      const job = add.mock.calls[0]![1]
      expect(job).toMatchObject({
        action: "INCOME",
        jobId: id,
        country: "BR",
        data: {
          incomeMode: "CASH",
          receivedAmount: "200.00",
          receivedDate: "2026-01-01",
          attachments: [],
        },
      })
      expect(job.data).not.toHaveProperty("costCenterId")
    } finally {
      spy.mockRestore()
    }
  })
  it("allows an expired RESOLVED INCOME continuation with valid evidence and rejects invalid payloads", async () => {
    const { costCenterId: _costCenterId, ...base } = expensePendingOperation()
    const valid: TelegramPendingOperation = {
      ...base,
      operationType: "INCOME",
      requestId: "ai",
      incomeMode: "CASH",
      country: "BR",
      receivedAmount: "200.00",
      receivedDate: "2026-01-01",
      attachments: [],
      options: [{ id: "concept-1", label: "Oferta" }],
      selectedFinancialConcept: { id: "concept-1", name: "Oferta" },
      assistanceResponse: {
        operationType: "INCOME",
        requestId: "ai",
        issues: [],
        status: "VALID",
        financialConcept: { status: "UNDEFINED", financialConceptId: null },
      },
      expiresAt: Date.now() - 1,
    }
    const add = jest.fn(async () => undefined)
    const getJob = jest.fn(async () => undefined)
    const spy = jest
      .spyOn(QueueRegistry.getInstance(), "getQueue")
      .mockReturnValue({ add, getJob } as never)
    try {
      await dispatchTelegramRegistration(valid, "es", () => true)
      expect(add).toHaveBeenCalledTimes(1)
      expect(add.mock.calls[0]![1]).toMatchObject({
        action: "INCOME",
        revision: 1,
        requestId: "ai",
        data: {
          incomeMode: "CASH",
          financialConceptId: "concept-1",
          receivedAmount: "200.00",
          receivedDate: "2026-01-01",
        },
      })

      add.mockClear()
      await expect(
        dispatchTelegramRegistration(
          {
            ...valid,
            selectedFinancialConcept: { id: "attacker", name: "Otro" },
          },
          "es",
          () => true
        )
      ).rejects.toThrow("Invalid or unavailable income continuation")
      await expect(
        dispatchTelegramRegistration(
          {
            ...valid,
            assistanceResponse: {
              ...valid.assistanceResponse,
              operationType: "PURCHASE",
            },
          } as unknown as TelegramPendingOperation,
          "es",
          () => true
        )
      ).rejects.toThrow()
      await expect(
        dispatchTelegramRegistration(
          {
            ...valid,
            incomeMode: "BANK",
          } as TelegramPendingOperation,
          "es",
          () => true
        )
      ).rejects.toThrow()
      await expect(
        dispatchTelegramRegistration(
          {
            ...valid,
            status: "PENDING",
          } as TelegramPendingOperation,
          "es",
          () => true
        )
      ).rejects.toThrow("Invalid or unavailable income continuation")
      expect(add).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })

  it("replaces a failed INCOME continuation job so it can be redispatched", async () => {
    const { costCenterId: _costCenterId, ...base } = expensePendingOperation()
    const operation: TelegramPendingOperation = {
      ...base,
      operationType: "INCOME",
      requestId: "ai",
      incomeMode: "CASH",
      country: "BR",
      receivedAmount: "200.00",
      receivedDate: "2026-01-01",
      attachments: [],
      options: [{ id: "concept-1", label: "Oferta" }],
      selectedFinancialConcept: { id: "concept-1", name: "Oferta" },
      assistanceResponse: {
        operationType: "INCOME",
        requestId: "ai",
        issues: [],
        status: "VALID",
        financialConcept: { status: "UNDEFINED", financialConceptId: null },
      },
    }
    const remove = jest.fn(async () => undefined)
    const add = jest.fn(async () => undefined)
    const getQueue = jest
      .spyOn(QueueRegistry.getInstance(), "getQueue")
      .mockReturnValue({
        getJob: jest.fn(async () => ({
          getState: jest.fn(async () => "failed"),
          remove,
        })),
        add,
      } as never)
    try {
      await dispatchTelegramRegistration(operation, "es", () => true)

      expect(remove).toHaveBeenCalledTimes(1)
      expect(add).toHaveBeenCalledTimes(1)
      expect(add.mock.calls[0]![1]).toMatchObject({
        action: "INCOME",
        jobId: "telegram-income-registration-session-1",
      })
    } finally {
      getQueue.mockRestore()
    }
  })

  it("uses IDs accepted by the installed BullMQ version", () => {
    expectBullMqJobIdToBeValid(
      buildTelegramAssistanceJobId("550e8400-e29b-41d4-a716-446655440000")
    )
    expectBullMqJobIdToBeValid(
      buildTelegramAssistanceNotificationJobId(
        "550e8400-e29b-41d4-a716-446655440000",
        "delivery-1"
      )
    )
  })

  it("keeps the PURCHASE continuation identity and adds the EXPENSE continuation identity", () => {
    const sessionId = "550e8400-e29b-41d4-a716-446655440000"
    expect(buildTelegramPurchaseRegistrationJobId(sessionId)).toBe(
      `telegram-purchase-registration-${sessionId}`
    )
    expect(buildTelegramExpenseRegistrationJobId(sessionId)).toBe(
      `telegram-expense-registration-${sessionId}`
    )
    expectBullMqJobIdToBeValid(
      buildTelegramPurchaseRegistrationJobId(sessionId)
    )
    expectBullMqJobIdToBeValid(buildTelegramExpenseRegistrationJobId(sessionId))
    expect(buildTelegramExpenseRegistrationJobId(sessionId)).not.toBe(
      buildTelegramPurchaseRegistrationJobId(sessionId)
    )
  })

  it("dispatches EXPENSE manual continuations with the expense job id and policy", async () => {
    const add = jest.fn(async () => undefined)
    const queue = {
      getJob: jest.fn(async () => undefined),
      add,
    }
    const getQueue = jest
      .spyOn(QueueRegistry.getInstance(), "getQueue")
      .mockReturnValue(queue as never)
    const operation = expensePendingOperation()
    try {
      await dispatchTelegramRegistration(operation, "es")

      expect(add).toHaveBeenCalledWith(
        "TelegramAssistanceJob",
        expect.objectContaining({
          action: "EXPENSE",
          sessionId: "session-1",
          correlationId: "session-1",
          jobId: "telegram-expense-registration-session-1",
          data: expect.objectContaining({
            financialConceptId: "concept-expense",
          }),
        }),
        {
          jobId: "telegram-expense-registration-session-1",
          attempts: 3,
          backoff: { type: "exponential", delay: 5000 },
          removeOnComplete: { age: 172800 },
          removeOnFail: { age: 604800 },
        }
      )
      expect(queue.getJob).toHaveBeenCalledWith(
        "telegram-expense-registration-session-1"
      )
    } finally {
      getQueue.mockRestore()
    }
  })

  it("deduplicates active EXPENSE continuations and replaces failed ones", async () => {
    const remove = jest.fn(async () => undefined)
    const add = jest.fn(async () => undefined)
    const getJob = jest
      .fn()
      .mockResolvedValueOnce({
        getState: jest.fn(async () => "waiting"),
        remove,
      })
      .mockResolvedValueOnce({
        getState: jest.fn(async () => "failed"),
        remove,
      })
    const getQueue = jest
      .spyOn(QueueRegistry.getInstance(), "getQueue")
      .mockReturnValue({ getJob, add } as never)
    try {
      await dispatchTelegramRegistration(expensePendingOperation(), "es")
      expect(remove).not.toHaveBeenCalled()
      expect(add).not.toHaveBeenCalled()

      await dispatchTelegramRegistration(expensePendingOperation(), "es")
      expect(remove).toHaveBeenCalledTimes(1)
      expect(add).toHaveBeenCalledTimes(1)
    } finally {
      getQueue.mockRestore()
    }
  })

  it("rejects a continuation whose operation type does not match its response", async () => {
    const getQueue = jest
      .spyOn(QueueRegistry.getInstance(), "getQueue")
      .mockReturnValue({
        getJob: jest.fn(async () => undefined),
        add: jest.fn(async () => undefined),
      } as never)
    const mismatched = {
      ...expensePendingOperation(),
      assistanceResponse: {
        ...expensePendingOperation().assistanceResponse,
        operationType: "PURCHASE",
      },
    } as unknown as TelegramPendingOperation
    try {
      await expect(
        dispatchTelegramRegistration(mismatched, "es")
      ).rejects.toThrow("type mismatch")
    } finally {
      getQueue.mockRestore()
    }
  })

  it("documents why the old colon-delimited IDs are invalid", () => {
    expect(() =>
      expectBullMqJobIdToBeValid("telegram-assistance:session-1")
    ).toThrow("Custom Id cannot contain :")
  })

  it("does not treat a completed job for another delivery generation as confirmation", async () => {
    const remove = jest.fn(async () => undefined)
    const add = jest.fn(async () => undefined)
    const queue = {
      getJob: jest.fn(async () => ({
        data: {
          stateKey: "state-key",
          deliveryId: "old-delivery",
        },
        getState: jest.fn(async () => "completed"),
        remove,
      })),
      add,
    }
    const getQueue = jest
      .spyOn(QueueRegistry.getInstance(), "getQueue")
      .mockReturnValue(queue as never)
    try {
      const result = await dispatchTelegramNotification({
        chatId: "100",
        message: "Nuevo resultado",
        stateKey: "state-key",
        sessionId: "session-1",
        correlationId: "correlation-1",
        deliveryId: "new-delivery",
        lang: "es",
        deliveryType: "MESSAGE",
        churchId: "church-1",
        userId: "user-1",
        telegramUserId: "100",
        action: "PURCHASE",
      })

      expect(result).toEqual({ queued: true, confirmed: false })
      expect(remove).toHaveBeenCalledTimes(1)
      expect(add).toHaveBeenCalledTimes(1)
    } finally {
      getQueue.mockRestore()
    }
  })

  it("uses a separate job identity for each delivery generation", () => {
    const sessionId = "session-1"
    expect(
      buildTelegramAssistanceNotificationJobId(sessionId, "prompt")
    ).not.toBe(
      buildTelegramAssistanceNotificationJobId(sessionId, "registered")
    )
  })
})
