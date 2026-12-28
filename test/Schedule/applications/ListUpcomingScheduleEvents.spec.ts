import { describe, expect, it } from "bun:test"
import { ListUpcomingScheduleEvents } from "@/Schedule/application/ListUpcomingScheduleEvents"
import {
  type IScheduleEventRepository,
  ScheduleEventType,
} from "@/Schedule/domain"
import { GenericException } from "@/Shared/domain"

const from = new Date("2026-12-28T12:00:00.000Z")
const request = {
  churchId: "church-a",
  from,
  to: new Date("2026-12-29T12:00:00.000Z"),
  page: 1,
  perPage: 20,
}

describe("Public upcoming schedule filters", () => {
  it("rejects invalid tenant, instant, type, horizon and page bounds before reading", async () => {
    let reads = 0
    const repo = {
      list: async () => {
        reads++
        return { count: 0, nextPag: null, results: [] }
      },
    } as unknown as IScheduleEventRepository
    const useCase = new ListUpcomingScheduleEvents(repo)
    const tooFar = new Date(from.getTime() + 90 * 24 * 60 * 60 * 1000 + 1)
    for (const invalid of [
      { churchId: "" },
      { churchId: " " },
      { churchId: undefined },
      { churchId: { $ne: null } },
      { from: "2026-12-28T12:00:00.000Z" },
      { from: new Date(NaN) },
      { to: "2026-12-29T12:00:00.000Z" },
      { to: new Date(NaN) },
      { to: new Date(from.getTime() - 1) },
      { to: tooFar },
      { type: "invalid" },
      { type: null },
      { page: 0 },
      { page: 1001 },
      { page: "1" },
      { perPage: 0 },
      { perPage: 51 },
      { perPage: 2.5 },
      { perPage: "20" },
    ]) {
      await expect(
        Reflect.apply(useCase.execute, useCase, [{ ...request, ...invalid }])
      ).rejects.toBeInstanceOf(GenericException)
    }
    expect(reads).toBe(0)
    const empty = { count: 0, nextPag: null, results: [] }
    expect(
      await useCase.execute({
        ...request,
        to: new Date(from.getTime() + 90 * 24 * 60 * 60 * 1000),
        type: ScheduleEventType.SUNDAY_SERVICE,
        page: 1000,
        perPage: 50,
      })
    ).toEqual(empty)
    expect(await useCase.execute({ ...request, to: from })).toEqual(empty)
    expect(reads).toBe(2)
  })
})
