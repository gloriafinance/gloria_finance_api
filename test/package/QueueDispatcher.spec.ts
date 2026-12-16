import { QueueDispatcher } from "@/package/queue/infrastructure/QueueDispatcher"
import { QueueName } from "@/package/queue/domain"

describe("QueueDispatcher", () => {
  it("rejects when the queue provider rejects the enqueue", async () => {
    const dispatcher = new (QueueDispatcher as any)() as QueueDispatcher
    ;(dispatcher as any).registry = {
      getQueue: () => ({
        add: jest.fn().mockRejectedValue(new Error("redis unavailable")),
      }),
    }

    await expect(
      dispatcher.dispatchConfirmed(QueueName.CreateFinancialRecordJob, {})
    ).rejects.toThrow("redis unavailable")
  })

  it("rejects when a queue is not registered", async () => {
    const dispatcher = new (QueueDispatcher as any)() as QueueDispatcher
    ;(dispatcher as any).registry = { getQueue: () => undefined }

    await expect(
      dispatcher.dispatchConfirmed(QueueName.CreateFinancialRecordJob, {})
    ).rejects.toThrow("queue CreateFinancialRecordJob not found")
  })

  it("retries a retained failed job instead of adding a duplicate", async () => {
    const dispatcher = new (QueueDispatcher as any)() as QueueDispatcher
    const retry = jest.fn().mockResolvedValue(undefined)
    const add = jest.fn()
    ;(dispatcher as any).registry = {
      getQueue: () => ({
        getJob: jest.fn().mockResolvedValue({
          getState: jest.fn().mockResolvedValue("failed"),
          retry,
        }),
        add,
      }),
    }

    await dispatcher.dispatchConfirmed(
      QueueName.CreateFinancialRecordJob,
      {},
      { jobId: "purchase-financial-purchase-abc" }
    )

    expect(retry).toHaveBeenCalledWith("failed")
    expect(add).not.toHaveBeenCalled()
  })

  it("requeues a completed primary job when recovery is requested", async () => {
    const dispatcher = new (QueueDispatcher as any)() as QueueDispatcher
    const retry = jest.fn().mockResolvedValue(undefined)
    ;(dispatcher as any).registry = {
      getQueue: () => ({
        getJob: jest.fn().mockResolvedValue({
          getState: jest.fn().mockResolvedValue("completed"),
          retry,
        }),
      }),
    }

    await dispatcher.dispatchConfirmed(
      QueueName.CreateFinancialRecordJob,
      { financialRecordId: "financial-1" },
      { jobId: "purchase-financial-purchase-abc", rerunCompleted: true }
    )

    expect(retry).toHaveBeenCalledWith("completed")
  })

  it("treats a concurrent completed-job recovery as already recovered", async () => {
    const dispatcher = new (QueueDispatcher as any)() as QueueDispatcher
    let state = "completed"
    const retry = jest.fn().mockImplementation(async () => {
      if (state !== "completed") {
        throw new Error("job is no longer completed")
      }
      state = "waiting"
    })
    const job = {
      getState: jest.fn().mockImplementation(async () => state),
      retry,
    }
    ;(dispatcher as any).registry = {
      getQueue: () => ({
        getJob: jest.fn().mockResolvedValue(job),
      }),
    }

    await Promise.all([
      dispatcher.dispatchConfirmed(
        QueueName.CreateFinancialRecordJob,
        {},
        { jobId: "purchase-financial-purchase-abc", rerunCompleted: true }
      ),
      dispatcher.dispatchConfirmed(
        QueueName.CreateFinancialRecordJob,
        {},
        { jobId: "purchase-financial-purchase-abc", rerunCompleted: true }
      ),
    ])

    expect(retry).toHaveBeenCalled()
  })

  it("treats a retry that completed concurrently as already recovered", async () => {
    const dispatcher = new (QueueDispatcher as any)() as QueueDispatcher
    const job = {
      retry: jest.fn().mockRejectedValue(new Error("job state changed")),
      getState: jest.fn().mockResolvedValue("completed"),
    }
    ;(dispatcher as any).registry = {
      getQueue: () => ({
        getJob: jest.fn().mockResolvedValue(job),
      }),
    }

    await expect(
      dispatcher.dispatchConfirmed(
        QueueName.CreateFinancialRecordJob,
        {},
        { jobId: "purchase-financial-purchase-abc", rerunCompleted: true }
      )
    ).resolves.toBeUndefined()
  })
})
