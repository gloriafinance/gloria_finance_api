import { QueueName } from "@/package/queue/domain"

export type QueueDispatchOptions = {
  delayMs?: number
  jobId?: string
  rerunCompleted?: boolean
}

export interface IQueueService {
  dispatch<T>(
    queueName: QueueName,
    args: T,
    options?: QueueDispatchOptions
  ): void

  dispatchConfirmed<T>(
    queueName: QueueName,
    args: T,
    options?: QueueDispatchOptions
  ): Promise<void>
}
