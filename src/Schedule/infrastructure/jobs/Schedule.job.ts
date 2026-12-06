import type { IListQueue } from "@/package/queue/domain"
import { CompleteFinishedScheduleEvents } from "@/Schedule/application/jobs/CompleteFinishedScheduleEvents.ts"
import { NotifyScheduleDay } from "@/Schedule/application/jobs/NotifyScheduleDay.ts"
import { NotificationEventsAgent } from "@/Schedule/application/jobs/agents/NotificationEvents.agent.ts"
import { ChurchMongoRepository } from "@/Church/infrastructure"
import { ScheduleEventMongoRepository } from "@/Schedule/infrastructure"
import { QueueService } from "@/package/queue/infrastructure"
import { CacheProviderService } from "@/Shared/infrastructure/services/CacheProvider.service"

export const ScheduleQueue = (): IListQueue[] => [
  {
    name: NotifyScheduleDay.name,
    useClass: NotifyScheduleDay,
    inject: [
      ChurchMongoRepository.getInstance(),
      ScheduleEventMongoRepository.getInstance(),
      QueueService.getInstance(),
      CacheProviderService.getInstance(),
      new NotificationEventsAgent(),
    ],
    scheduler: {
      pattern: "0 6 * * *",
      tz: "UTC",
    },
  },
  {
    name: CompleteFinishedScheduleEvents.name,
    useClass: CompleteFinishedScheduleEvents,
    inject: [ScheduleEventMongoRepository.getInstance()],
    scheduler: {
      pattern: "30 4 * * *",
      tz: "UTC",
    },
  },
]
