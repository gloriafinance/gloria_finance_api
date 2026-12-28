import { describe, expect, it, mock } from "bun:test"
import { Client } from "@modelcontextprotocol/client"
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server"
import { createUpcomingEventsTool } from "@/SecuritySystem/infrastructure/mcp/UpcomingEventsTool"
import { createCashFlowTool } from "@/SecuritySystem/infrastructure/mcp/FinancialReadTools"
import type { McpToolRegistration } from "@/SecuritySystem/infrastructure/mcp/McpToolRegistry"
import {
  ScheduleEventType,
  type UpcomingScheduleEventDTO,
} from "@/Schedule/domain"
import type { CashFlowReportResult } from "@/Reports/domain"
import type { Paginate } from "@abejarano/ts-mongodb-criteria"

async function registered(tool: McpToolRegistration) {
  const server = new McpServer({ name: "read-test", version: "1.0.0" })
  tool.register(
    server,
    { token: "test", clientId: "test", scopes: [tool.requirement.scope] },
    async () => ({ churchId: "test-church", userId: "test-user" }),
    async (work) => work(),
    () => {}
  )
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair()
  const client = new Client({ name: "read-test", version: "1.0.0" })
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  return {
    client,
    async close() {
      await client.close()
      await server.close()
    },
  }
}

describe("Read-only projections of schedule and realized cash flow", () => {
  it("captures server time once per call, accepts exact horizon/instant and rejects invalid returned event DTOs", async () => {
    const from = new Date("2026-12-28T12:00:00.000Z")
    const to = new Date(from.getTime() + 90 * 86_400_000)
    const clock = mock(() => new Date(from))
    const event: UpcomingScheduleEventDTO = {
      title: "Public event",
      type: ScheduleEventType.SUNDAY_SERVICE,
      startsAt: new Date(from.getTime() - 100),
      endsAt: from,
      timezone: "America/Caracas",
      location: { name: "Public place" },
    }
    let page: Paginate<UpcomingScheduleEventDTO> = {
      count: 1,
      nextPag: null,
      results: [event],
    }
    const execute = mock(async () => page)
    const fixture = await registered(
      createUpcomingEventsTool({ execute }, clock)
    )
    const args = { to: to.toISOString(), page: 1, perPage: 1 }
    const call = (arguments_: Record<string, unknown>) =>
      fixture.client.callTool({
        name: "list_upcoming_events",
        arguments: arguments_,
      })
    try {
      const result = await call(args)
      expect(result.isError).not.toBe(true)
      expect(clock).toHaveBeenCalledTimes(1)
      expect(execute).toHaveBeenCalledWith({
        churchId: "test-church",
        from,
        to,
        page: 1,
        perPage: 1,
      })
      expect(
        (await call({ ...args, to: from.toISOString() })).isError
      ).not.toBe(true)
      expect(clock).toHaveBeenCalledTimes(2)
      expect(
        (await call({ ...args, to: new Date(to.getTime() + 1).toISOString() }))
          .isError
      ).toBe(true)
      expect(execute).toHaveBeenCalledTimes(2)
      for (const patch of [
        { startsAt: new Date(NaN) },
        { endsAt: new Date(from.getTime() - 1) },
        { startsAt: new Date(to.getTime() + 1) },
        { timezone: "+04:00" },
        { title: "x".repeat(151) },
        { location: { name: " " } },
      ]) {
        page = { count: 1, nextPag: null, results: [{ ...event, ...patch }] }
        const bad = await call(args)
        expect(bad.isError).toBe(true)
        expect(bad.structuredContent).toBeUndefined()
      }
      page = { count: 3, nextPag: 3, results: [event] }
      expect((await call(args)).isError).toBe(true)
    } finally {
      await fixture.close()
    }
  })

  it("projects exact source figures, rejects nonfinite or invalid period shape/order, never exposes projections", async () => {
    const period = new Date("2026-11-01T00:00:00.000Z")
    const row = { period, entries: 10, exits: 2, net: 8, runningBalance: 13 }
    const initial: CashFlowReportResult = {
      coverage: { excludedLegacyMissingSymbolBeforeStart: 0, excludedLegacyMissingSymbolInRange: 0 },
      summary: {
        openingBalance: 5,
        entries: 10,
        exits: 2,
        net: 8,
        closingBalance: 13,
      },
      series: [row],
      projection: {
        status: "available",
        historicalMonthCount: 4,
        buckets: [
          {
            period: new Date("2026-12-01T00:00:00.000Z"),
            projectedEntries: 999,
            projectedExits: 0,
            projectedNet: 999,
            projectedBalance: 1012,
          },
        ],
      },
    }
    let report = initial
    const execute = mock(async () => report)
    const fixture = await registered(createCashFlowTool({ execute }))
    const args = {
      startDate: "2026-11-02",
      endDate: "2026-11-30",
      groupBy: "week",
      symbol: "R$",
    }
    const call = () =>
      fixture.client.callTool({ name: "get_cash_flow", arguments: args })
    try {
      const result = await call()
      expect(result.structuredContent).toEqual({
        ...args,
        coverage: { ...initial.coverage, warning: null },
        summary: initial.summary,
        series: [{ ...row, period: period.toISOString() }],
      })
      expect(execute).toHaveBeenCalledWith({
        ...args,
        churchId: "test-church",
        startDate: new Date("2026-11-02T00:00:00.000Z"),
        endDate: new Date("2026-11-30T23:59:59.999Z"),
        includeProjection: false,
      })
      report = { ...initial, coverage: { excludedLegacyMissingSymbolBeforeStart: 2, excludedLegacyMissingSymbolInRange: 1 } }
      const partial = await call()
      expect(partial.structuredContent).toMatchObject({
        coverage: { ...report.coverage, warning: expect.stringContaining("not an exact historical balance") },
        summary: initial.summary,
      })
      expect(partial.content).toEqual([{ type: "text", text: JSON.stringify(partial.structuredContent) }])
      for (const series of [
        [{ ...row, period: new Date(NaN) }],
        [{ ...row, period: new Date("2026-10-25T00:00:00.000Z") }],
        [{ ...row, period: new Date("2026-11-02T00:00:00.000Z") }],
        [{ ...row, period: new Date("2026-11-01T01:00:00.000Z") }],
        [{ ...row, period: new Date("2026-12-06T00:00:00.000Z") }],
        [row, row],
        [{ ...row, entries: Infinity }],
      ]) {
        report = { ...initial, series }
        const bad = await call()
        expect(bad.isError).toBe(true)
        expect(bad.structuredContent).toBeUndefined()
      }
      report = { ...initial, summary: { ...initial.summary, net: NaN } }
      expect((await call()).isError).toBe(true)
    } finally {
      await fixture.close()
    }
  })
})
