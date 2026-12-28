import {
  MongoRepository,
  MongoCriteriaConverter,
  MongoTransaction,
  type Criteria,
  type MongoReadOptions,
  type Paginate,
} from "@abejarano/ts-mongodb-criteria"
import { GenericException } from "@/Shared/domain"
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

  // Criteria 2.3.0 equality/range matches arrays, even in the page count.
  // Its converter is public but page/count hooks are private. Keep original
  // filters indexable; require scalar BSON types for filtered fields.
  // Global schedule jobs need no tenant filter.
  override async list(
    criteria: Criteria,
    options?: MongoReadOptions
  ): Promise<Paginate<ScheduleEvent>> {
    const query = new MongoCriteriaConverter().convert(criteria)
    if (Object.hasOwn(query.filter, "churchId")) {
      const tenant: unknown = query.filter.churchId
      if (
        typeof tenant !== "object" ||
        tenant === null ||
        Object.keys(tenant).length !== 1 ||
        !("$eq" in tenant) ||
        typeof tenant.$eq !== "string" ||
        !tenant.$eq ||
        tenant.$eq.trim() !== tenant.$eq
      ) {
        throw new GenericException("Invalid schedule tenant filter")
      }
    }
    if (
      options?.relations?.length ||
      options?.joins?.length ||
      Object.hasOwn(query.filter, "$expr")
    ) {
      throw new GenericException("Unsupported schedule list options")
    }
    const scalarChecks = Object.entries({
      churchId: "string",
      visibility: "string",
      status: "string",
      type: "string",
      startsAt: "date",
      endsAt: "date",
    })
      .filter(([field]) => Object.hasOwn(query.filter, field))
      .map(([field, type]) => ({ $eq: [{ $type: "$" + field }, type] }))
    const filter = {
      ...query.filter,
      ...(scalarChecks.length ? { $expr: { $and: scalarChecks } } : {}),
    }
    const collection = await this.collection()
    const session = MongoTransaction.sessionFor(options?.transaction)
    const readOptions = session ? { session } : undefined
    const documents = await collection
      .find(filter, readOptions)
      .sort(query.sort)
      .skip(query.skip)
      .limit(query.limit)
      .toArray()
    const results = documents.map(({ _id, ...primitives }) => {
      // Do not allow legacy hydration's coercion to create apparently valid
      // public fields from malformed stored data on a returned page.
      for (const value of [
        primitives.title,
        primitives.timezone,
        primitives.location?.name,
      ]) {
        if (typeof value !== "string" || !value || value.trim() !== value)
          throw new GenericException("Invalid stored schedule display field")
      }
      for (const value of [primitives.startsAt, primitives.endsAt]) {
        if (!(value instanceof Date) || !Number.isFinite(value.getTime()))
          throw new GenericException("Invalid stored schedule date")
      }
      const event = ScheduleEvent.fromPrimitives(primitives)
      event.assignId(_id.toString())
      return event
    })
    const count = await collection.countDocuments(filter, readOptions)
    const nextPag =
      results.length > 0 &&
      query.limit > 0 &&
      criteria.currentPage * query.limit < count
        ? Number(criteria.currentPage) + 1
        : null
    return { results, count, nextPag }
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
