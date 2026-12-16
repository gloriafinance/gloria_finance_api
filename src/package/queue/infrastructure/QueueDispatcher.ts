import type { IQueueService, QueueDispatchOptions } from "../domain"
import { QueueName } from "../domain"
import { QueueRegistry } from "./QueueRegistry.ts"
import { RequestContext } from "bun-platform-kit"

export class QueueDispatcher implements IQueueService {
  private static instance: QueueDispatcher
  private registry: QueueRegistry

  private constructor() {
    this.registry = QueueRegistry.getInstance()
  }

  static getInstance(): QueueDispatcher {
    if (!QueueDispatcher.instance) {
      QueueDispatcher.instance = new QueueDispatcher()
    }
    return QueueDispatcher.instance
  }

  /**
   * Envía un trabajo a una cola específica
   */
  dispatch<T>(
    queueName: QueueName,
    args: T,
    options?: QueueDispatchOptions
  ): void {
    const currentRequestId = RequestContext.requestId
    const requestId = currentRequestId || crypto.randomUUID()

    console.log(
      `Dispatching job to queue ${queueName} (RequestId: ${requestId})`
    )

    RequestContext.run({ requestId }, async () => {
      const queue = this.registry.getQueue(queueName)

      if (!queue) {
        console.error(`Cannot dispatch job: queue ${queueName} not found`)
        return
      }

      try {
        const jobData = { ...args, requestId }
        await queue.add(queueName, jobData, {
          delay: Math.max(0, Number(options?.delayMs ?? 0)),
          jobId: options?.jobId,
        })
      } catch (error) {
        console.error(`Error dispatching job to queue ${queueName}:`, error)
      }
    })
  }

  dispatchConfirmed<T>(
    queueName: QueueName,
    args: T,
    options?: QueueDispatchOptions
  ): Promise<void> {
    const currentRequestId = RequestContext.requestId
    const requestId = currentRequestId || crypto.randomUUID()

    console.log(
      `Dispatching job to queue ${queueName} (RequestId: ${requestId})`
    )

    return new Promise<void>((resolve, reject) => {
      RequestContext.run({ requestId }, () => {
        void (async () => {
          const queue = this.registry.getQueue(queueName)

          if (!queue) {
            throw new Error(`Cannot dispatch job: queue ${queueName} not found`)
          }

          try {
            // Incluir el ID de solicitud en los datos del trabajo
            const jobData = { ...args, requestId }

            // BullMQ requiere un nombre de job como primer parámetro
            // Usamos el queueName como nombre del job por defecto
            if (options?.jobId && typeof queue.getJob === "function") {
              const existing = await queue.getJob(options.jobId)
              if (existing) {
                const state = await existing.getState()
                if (state === "failed") {
                  await this.retryFinishedJob(existing, "failed")
                  return
                }
                if (state === "completed") {
                  if (options.rerunCompleted) {
                    await this.retryFinishedJob(existing, "completed")
                  }
                  return
                }
                return
              }
            }

            await queue.add(queueName, jobData, {
              delay: Math.max(0, Number(options?.delayMs ?? 0)),
              jobId: options?.jobId,
            })
          } catch (error) {
            console.error(`Error dispatching job to queue ${queueName}:`, error)
            throw error
          }
        })().then(resolve, reject)
      })
    })
  }

  private async retryFinishedJob(
    job: {
      retry: (state: "completed" | "failed") => Promise<void>
      getState: () => Promise<string>
    },
    state: "completed" | "failed"
  ): Promise<void> {
    try {
      await job.retry(state)
    } catch (error) {
      const currentState = await job.getState()
      if (
        currentState !== "waiting" &&
        currentState !== "active" &&
        currentState !== "delayed" &&
        currentState !== "prioritized" &&
        currentState !== "waiting-children" &&
        currentState !== "paused" &&
        currentState !== "completed"
      ) {
        throw error
      }
    }
  }

  /**
   * Obtiene estadísticas básicas de todas las colas
   */
  async getQueueStats(): Promise<Record<string, any>> {
    const stats: Record<string, any> = {}
    const queues = this.registry.getAllQueues()

    for (const queue of queues) {
      // BullMQ usa getJobCounts() que retorna un objeto con conteos
      const queueStats = await queue.getJobCounts()
      stats[queue.name] = queueStats
    }

    return stats
  }

  /**
   * Limpia las colas (elimina trabajos completados y fallidos)
   */
  async cleanQueues(): Promise<void> {
    console.log("Cleaning all queues")

    const cleanPromises = this.registry.getAllQueues().map(async (queue) => {
      try {
        // BullMQ clean() tiene syntax: clean(grace, limit, type)
        await queue.clean(86400000, 100, "completed") // Limpiar trabajos completados más antiguos que 1 día
        await queue.clean(604800000, 100, "failed") // Limpiar trabajos fallidos más antiguos que 1 semana
        console.log(`Queue ${queue.name} cleaned`)
      } catch (error) {
        console.error(`Error cleaning queue ${queue.name}:`, error)
      }
    })

    await Promise.all(cleanPromises)
    console.log("All queues cleaned")
  }
}
