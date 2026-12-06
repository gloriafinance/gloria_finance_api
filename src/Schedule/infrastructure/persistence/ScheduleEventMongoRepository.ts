import { MongoRepository } from "@abejarano/ts-mongodb-criteria"
import { Collection } from "mongodb"
import { ScheduleEvent } from "../../domain/ScheduleEvent"
import { ScheduleEventStatus } from "../../domain/enums/ScheduleEventType"
import type { IScheduleEventRepository } from "../../domain/interfaces/ScheduleEventRepository.interface"

export class ScheduleEventMongoRepository
  extends MongoRepository<ScheduleEvent>
  implements IScheduleEventRepository
{
  private static instance: ScheduleEventMongoRepository

  private constructor() {
    super(ScheduleEvent)
  }

  static getInstance(): ScheduleEventMongoRepository {
    if (ScheduleEventMongoRepository.instance) {
      return ScheduleEventMongoRepository.instance
    }
    ScheduleEventMongoRepository.instance = new ScheduleEventMongoRepository()
    return ScheduleEventMongoRepository.instance
  }

  protected async ensureIndexes(collection: Collection): Promise<void> {
    await collection.createIndex(
      { churchId: 1, scheduleId: 1 },
      { unique: true, background: true, name: "idx_schedule_church_id" }
    )

    await collection.createIndex(
      { churchId: 1, startsAt: 1 },
      { background: true, name: "idx_schedule_church_starts_at" }
    )

    await collection.createIndex(
      { churchId: 1, status: 1, startsAt: 1 },
      { background: true, name: "idx_schedule_church_status_starts_at" }
    )

    await collection.createIndex(
      { churchId: 1, type: 1, visibility: 1, status: 1 },
      { background: true, name: "idx_schedule_filters" }
    )

    await collection.createIndex(
      { status: 1, startsAt: 1 },
      { background: true, name: "idx_schedule_status_starts_at" }
    )

    await collection.createIndex(
      { status: 1, endsAt: 1 },
      { background: true, name: "idx_schedule_status_ends_at" }
    )
  }

  async completeIfPublished(
    churchId: string,
    scheduleId: string,
    completedAt: Date
  ): Promise<boolean> {
    const collection = await this.collection()

    const result = await collection.updateOne(
      {
        churchId,
        scheduleId,
        status: ScheduleEventStatus.PUBLISHED,
      },
      {
        $set: {
          status: ScheduleEventStatus.COMPLETED,
          updatedAt: completedAt,
        },
      }
    )

    return result.modifiedCount === 1
  }
}
