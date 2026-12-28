import { afterAll, beforeAll, describe, expect, it, mock } from "bun:test"
import { randomUUID } from "node:crypto"
import { MongoClientFactory } from "@abejarano/ts-mongodb-criteria"
import type { CommandStartedEvent, Db, MongoClient } from "mongodb"
import { ListUpcomingScheduleEvents } from "@/Schedule/application/ListUpcomingScheduleEvents"
import { CompleteFinishedScheduleEvents } from "@/Schedule/application/jobs/CompleteFinishedScheduleEvents"
import { NotifyScheduleDay } from "@/Schedule/application/jobs/NotifyScheduleDay"
import { Church } from "@/Church/domain/Church"
import { ChurchStatus } from "@/Church/domain/enums/ChurchStatus.enum"
import { ListScheduleEvents } from "@/Schedule/application/ListScheduleEvents"
import { ScheduleEventMongoRepository } from "@/Schedule/infrastructure/persistence/ScheduleEventMongoRepository"
import {
  ScheduleEventType,
  ScheduleEventStatus,
  ScheduleEventVisibility,
} from "@/Schedule/domain"

const testMongoUri = process.env.MONGO_TEST_URI
const suite = testMongoUri ? describe : describe.skip
const churchId = "church-agenda"
const other = "church-agenda-other"
const from = new Date("2026-12-28T12:00:00.000Z")
const to = new Date("2026-12-29T12:00:00.000Z")
const request = { churchId, from, to, page: 1, perPage: 2 }

function event(
  title: string,
  startsAt: string,
  endsAt: string,
  options: {
    churchId?: string
    visibility?: ScheduleEventVisibility
    status?: ScheduleEventStatus
    type?: ScheduleEventType
  } = {}
) {
  return {
    scheduleId: "synthetic-id-" + title,
    churchId: options.churchId ?? churchId,
    title,
    type: options.type ?? ScheduleEventType.SUNDAY_SERVICE,
    startsAt: new Date(startsAt),
    endsAt: new Date(endsAt),
    timezone: "America/Caracas",
    location: { name: "Synthetic public place" },
    visibility: options.visibility ?? ScheduleEventVisibility.PUBLIC,
    status: options.status ?? ScheduleEventStatus.PUBLISHED,
    description: "SENSITIVE_FREE_TEXT",
    director: { memberId: "SENSITIVE_MEMBER_ID", name: "SENSITIVE_DIRECTOR" },
    preacher: { memberId: "SENSITIVE_PREACHER_ID", name: "SENSITIVE_PREACHER" },
    teams: [
      {
        departmentId: "SENSITIVE_DEPARTMENT_ID",
        departmentName: "SENSITIVE_DEPARTMENT",
        participants: [
          {
            memberId: "SENSITIVE_PARTICIPANT_ID",
            name: "SENSITIVE_PARTICIPANT",
          },
        ],
      },
    ],
    createdByUserId: "SENSITIVE_CREATOR",
    createdAt: new Date("2026-12-25T00:00:00.000Z"),
    updatedByUserId: "SENSITIVE_EDITOR",
    updatedAt: new Date("2026-12-26T00:00:00.000Z"),
  }
}

suite("Public upcoming schedule on isolated MongoDB replica set", () => {
  let db: Db
  let client: MongoClient
  const previousUri = process.env.MONGO_URI
  const repository = ScheduleEventMongoRepository.getInstance()
  const upcoming = new ListUpcomingScheduleEvents(repository)
  const calendar = new ListScheduleEvents(repository)

  beforeAll(async () => {
    const uri = new URL(testMongoUri!)
    uri.pathname =
      "/gloria_upcoming_agenda_test_" + randomUUID().replaceAll("-", "")
    uri.searchParams.set("readPreference", "primary")
    uri.searchParams.set("readConcernLevel", "majority")
    uri.searchParams.set("w", "majority")
    uri.searchParams.set("monitorCommands", "true")
    process.env.MONGO_URI = uri.toString()
    client = await MongoClientFactory.createClient()
    db = client.db()
    expect((await db.admin().command({ hello: 1 })).setName).toBeDefined()
    await db
      .collection("schedule_events")
      .insertMany([
        event(
          "Multi-day",
          "2026-12-27T20:00:00-04:00",
          "2026-12-28T13:00:00.000Z"
        ),
        event(
          "Ends exactly now",
          "2026-12-28T10:00:00.000Z",
          "2026-12-28T12:00:00.000Z"
        ),
        event(
          "Starts exactly now",
          "2026-12-28T12:00:00.000Z",
          "2026-12-28T13:30:00.000Z"
        ),
        event(
          "Afternoon",
          "2026-12-28T14:00:00.000Z",
          "2026-12-28T15:00:00.000Z",
          { type: ScheduleEventType.BIBLE_STUDY }
        ),
        event(
          "Starts exactly to",
          "2026-12-29T12:00:00.000Z",
          "2026-12-29T13:00:00.000Z"
        ),
        event(
          "Expired",
          "2026-12-28T08:00:00.000Z",
          "2026-12-28T11:59:59.999Z"
        ),
        event(
          "After window",
          "2026-12-29T12:00:00.001Z",
          "2026-12-29T13:00:00.000Z"
        ),
        event(
          "Internal",
          "2026-12-28T12:05:00.000Z",
          "2026-12-28T16:00:00.000Z",
          { visibility: ScheduleEventVisibility.INTERNAL_LEADERS }
        ),
        ...[
          ScheduleEventStatus.DRAFT,
          ScheduleEventStatus.SUSPENDED,
          ScheduleEventStatus.CANCELLED,
          ScheduleEventStatus.COMPLETED,
        ].map((status) =>
          event(
            status,
            "2026-12-28T12:05:00.000Z",
            "2026-12-28T16:00:00.000Z",
            { status }
          )
        ),
        event(
          "Other church",
          "2026-12-28T12:05:00.000Z",
          "2026-12-28T16:00:00.000Z",
          { churchId: other }
        ),
      ])
  })

  afterAll(async () => {
    if (db) await db.dropDatabase()
    await MongoClientFactory.closeClient()
    if (previousUri === undefined) delete process.env.MONGO_URI
    else process.env.MONGO_URI = previousUri
  })

  it("filters and paginates public/published overlapping events before projecting only public fields", async () => {
    const commands: CommandStartedEvent[] = []
    const monitor = (entry: CommandStartedEvent) => {
      if (
        entry.commandName === "find" &&
        entry.command.find === "schedule_events"
      )
        commands.push(entry)
    }
    client.on("commandStarted", monitor)
    let first
    try {
      first = await upcoming.execute(request)
    } finally {
      client.off("commandStarted", monitor)
    }
    expect(commands).toHaveLength(1)
    expect(commands[0]?.command.filter).toEqual({
      churchId: { $eq: churchId },
      visibility: { $eq: ScheduleEventVisibility.PUBLIC },
      status: { $eq: ScheduleEventStatus.PUBLISHED },
      endsAt: { $gte: from },
      startsAt: { $lte: to },
      $expr: {
        $and: [
          { $eq: [{ $type: "$churchId" }, "string"] },
          { $eq: [{ $type: "$visibility" }, "string"] },
          { $eq: [{ $type: "$status" }, "string"] },
          { $eq: [{ $type: "$startsAt" }, "date"] },
          { $eq: [{ $type: "$endsAt" }, "date"] },
        ],
      },
    })
    expect(commands[0]?.command.sort).toEqual(new Map([["startsAt", 1]]))
    expect(commands[0]?.command.limit).toBe(2)
    expect(commands[0]?.command.readConcern?.level).toBe("majority")
    expect(first.count).toBe(5)
    expect(first.nextPag).toBe(2)
    expect(first.results.map((row) => row.title)).toEqual([
      "Multi-day",
      "Ends exactly now",
    ])
    expect(first.results[0]).toEqual({
      title: "Multi-day",
      type: ScheduleEventType.SUNDAY_SERVICE,
      startsAt: new Date("2026-12-28T00:00:00.000Z"),
      endsAt: new Date("2026-12-28T13:00:00.000Z"),
      timezone: "America/Caracas",
      location: { name: "Synthetic public place" },
    })
    const second = await upcoming.execute({ ...request, page: 2 })
    expect(second.count).toBe(5)
    expect(second.nextPag).toBe(3)
    expect(second.results.map((row) => row.title)).toEqual([
      "Starts exactly now",
      "Afternoon",
    ])
    const third = await upcoming.execute({ ...request, page: 3 })
    expect(third.nextPag).toBeNull()
    expect(third.results.map((row) => row.title)).toEqual(["Starts exactly to"])
    expect(await upcoming.execute({ ...request, page: 4 })).toEqual({
      count: 5,
      nextPag: null,
      results: [],
    })
    const serialized = JSON.stringify([first, second, third])
    for (const forbidden of [
      "SENSITIVE_",
      "synthetic-id-",
      "churchId",
      "scheduleId",
      "director",
      "preacher",
      "participants",
      "description",
      "createdByUserId",
      "updatedByUserId",
    ])
      expect(serialized).not.toContain(forbidden)
    expect(serialized).toContain("2026-12-28T00:00:00.000Z")
  })

  it("uses inclusive boundaries and optional type, isolates another church", async () => {
    const atNow = await upcoming.execute({ ...request, to: from, perPage: 50 })
    expect(atNow.results.map((row) => row.title)).toEqual([
      "Multi-day",
      "Ends exactly now",
      "Starts exactly now",
    ])
    const type = await upcoming.execute({
      ...request,
      type: ScheduleEventType.BIBLE_STUDY,
    })
    expect(type.count).toBe(1)
    expect(type.results[0]?.title).toBe("Afternoon")
    const foreign = await upcoming.execute({ ...request, churchId: other })
    expect(foreign.count).toBe(1)
    expect(foreign.results[0]?.title).toBe("Other church")
  })

  it("maintains calendar startsAt semantics with both date boundaries or either unilateral filter", async () => {
    const query = {
      churchId,
      visibility: ScheduleEventVisibility.PUBLIC,
      status: ScheduleEventStatus.PUBLISHED,
      page: 1,
      perPage: 50,
    }
    const both = await calendar.execute({
      ...query,
      from: from.toISOString(),
      to: to.toISOString(),
    })
    expect(both.results.map((row) => row.getTitle())).toEqual([
      "Starts exactly now",
      "Afternoon",
      "Starts exactly to",
    ])
    const fromOnly = await calendar.execute({
      ...query,
      from: from.toISOString(),
    })
    expect(fromOnly.results.map((row) => row.getTitle())).toEqual([
      "Starts exactly now",
      "Afternoon",
      "Starts exactly to",
      "After window",
    ])
    const toOnly = await calendar.execute({ ...query, to: to.toISOString() })
    expect(toOnly.results.map((row) => row.getTitle())).toEqual([
      "Multi-day",
      "Expired",
      "Ends exactly now",
      "Starts exactly now",
      "Afternoon",
      "Starts exactly to",
    ])
  })

  it("REST calendar preserves query strings and authenticates tenant rather than accepting client selector", async () => {
    const { ScheduleController } =
      await import("@/Schedule/infrastructure/http/controllers/Schedule.controller")
    const controller = new ScheduleController()
    const response = {
      status: mock(() => response),
      send: mock((_payload: unknown) => undefined),
    }
    await Reflect.apply(controller.list, controller, [
      {
        churchId: other,
        visibility: "PUBLIC",
        status: "PUBLISHED",
        from: from.toISOString(),
        to: to.toISOString(),
        page: "1",
        perPage: "20",
      },
      { auth: { churchId } },
      response,
    ])
    expect(response.status).toHaveBeenCalledWith(200)
    expect(response.send).toHaveBeenCalledWith(
      expect.objectContaining({
        count: 3,
        nextPag: null,
        results: ["Starts exactly now", "Afternoon", "Starts exactly to"].map(
          (title) => expect.objectContaining({ title, churchId })
        ),
      })
    )
  })

  it("excludes ambiguous tenant/status/visibility/date arrays from the same page and count", async () => {
    const base = event(
      "Ambiguous",
      "2026-12-29T00:00:00.000Z",
      "2026-12-29T01:00:00.000Z"
    )
    const rows = [
      { ...base, scheduleId: "ambiguous-two", churchId: [churchId, other] },
      { ...base, scheduleId: "ambiguous-one", churchId: [churchId] },
      {
        ...base,
        scheduleId: "ambiguous-status",
        status: [ScheduleEventStatus.PUBLISHED, ScheduleEventStatus.DRAFT],
      },
      {
        ...base,
        scheduleId: "ambiguous-visibility",
        visibility: [
          ScheduleEventVisibility.PUBLIC,
          ScheduleEventVisibility.INTERNAL_LEADERS,
        ],
      },
      { ...base, scheduleId: "ambiguous-start", startsAt: [base.startsAt] },
      { ...base, scheduleId: "ambiguous-end", endsAt: [base.endsAt] },
      {
        ...base,
        scheduleId: "ambiguous-type",
        type: [ScheduleEventType.SUNDAY_SERVICE],
      },
    ]
    try {
      await db.collection("schedule_events").insertMany(rows.slice(0, -1))
      const first = await upcoming.execute({ ...request, perPage: 1 })
      const foreign = await upcoming.execute({
        ...request,
        churchId: other,
        perPage: 1,
      })
      expect(first.count).toBe(5)
      expect(first.nextPag).toBe(2)
      expect(foreign.count).toBe(1)
      expect(foreign.nextPag).toBeNull()
      expect(foreign.results[0]?.title).toBe("Other church")
      await db.collection("schedule_events").insertOne(rows.at(-1)!)
      const typed = await upcoming.execute({
        ...request,
        type: ScheduleEventType.SUNDAY_SERVICE,
        perPage: 1,
      })
      expect(typed.count).toBe(4)
      expect(typed.results[0]?.title).toBe("Multi-day")
    } finally {
      await db
        .collection("schedule_events")
        .deleteMany({ scheduleId: { $in: rows.map((row) => row.scheduleId) } })
    }
  })

  it("rejects malformed projected fields on a returned page without coercion", async () => {
    const collection = db.collection("schedule_events")
    const key = { scheduleId: "synthetic-id-Multi-day" }
    const original = await collection.findOne(key)
    expect(original).not.toBeNull()
    try {
      for (const patch of [
        { title: 12 },
        { "location.name": 12 },
        { timezone: " America/Caracas " },
      ]) {
        await collection.updateOne(key, { $set: patch })
        await expect(upcoming.execute(request)).rejects.toThrow(
          "Invalid stored schedule display field"
        )
        await collection.updateOne(key, {
          $set: {
            title: original!.title,
            location: original!.location,
            timezone: original!.timezone,
          },
        })
      }
      const result = await upcoming.execute(request)
      expect(result.count).toBe(5)
    } finally {
      await collection.replaceOne(key, original!)
    }
  })

  it("preserves global completion and per-church notification jobs with actual repository", async () => {
    const collection = db.collection("schedule_events")
    const rows = [
      event("job-A", "2026-01-01T14:00:00.000Z", "2026-01-01T15:00:00.000Z"),
      event("job-B", "2026-01-01T14:00:00.000Z", "2026-01-01T15:00:00.000Z", {
        churchId: other,
      }),
      event(
        "job-draft",
        "2026-01-01T14:00:00.000Z",
        "2026-01-01T15:00:00.000Z",
        { status: ScheduleEventStatus.DRAFT }
      ),
      event(
        "job-future",
        "2026-01-03T14:00:00.000Z",
        "2026-01-03T15:00:00.000Z"
      ),
    ]
    const ids = rows.map((row) => row.scheduleId)
    await collection.insertMany(rows)
    try {
      const churches = [churchId, other].map((churchId) =>
        Church.fromPrimitives({
          churchId,
          status: ChurchStatus.ACTIVE,
          timezone: "America/Caracas",
          notificationTime: "09:00",
        })
      )
      // Stub only external queue/cache/notification generation; Mongo is real.
      const dispatch = mock(() => undefined)
      const notification = new NotifyScheduleDay(
        { all: async () => churches } as never,
        repository,
        { dispatch } as never,
        { get: async () => false, set: async () => undefined } as never,
        {
          execute: async () => ({
            title: "Synthetic title",
            body: "Synthetic message",
          }),
        } as never
      )
      await notification.handle({ referenceDate: "2026-01-01T12:00:00.000Z" })
      expect(dispatch).toHaveBeenCalledTimes(2)
      const completion = new CompleteFinishedScheduleEvents(repository)
      await completion.handle({ referenceDate: "2026-01-02T00:00:00.000Z" })
      const persisted = await collection
        .find({ scheduleId: { $in: ids } })
        .toArray()
      expect(
        Object.fromEntries(persisted.map((row) => [row.title, row.status]))
      ).toEqual({
        "job-A": "COMPLETED",
        "job-B": "COMPLETED",
        "job-draft": "DRAFT",
        "job-future": "PUBLISHED",
      })
      await completion.handle({ referenceDate: "2026-01-02T00:00:00.000Z" })
      expect(
        await collection.countDocuments({
          scheduleId: { $in: ids },
          status: "COMPLETED",
        })
      ).toBe(2)
    } finally {
      await collection.deleteMany({ scheduleId: { $in: ids } })
    }
  })
})
