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
      dispatcher.dispatch(QueueName.CreateFinancialRecordJob, {})
    ).rejects.toThrow("redis unavailable")
  })

  it("rejects when a queue is not registered", async () => {
    const dispatcher = new (QueueDispatcher as any)() as QueueDispatcher
    ;(dispatcher as any).registry = { getQueue: () => undefined }

    await expect(
      dispatcher.dispatch(QueueName.CreateFinancialRecordJob, {})
    ).rejects.toThrow("queue CreateFinancialRecordJob not found")
  })
})
