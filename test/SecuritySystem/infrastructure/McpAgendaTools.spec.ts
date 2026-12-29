import { describe, expect, it, mock } from "bun:test"
import { Client } from "@modelcontextprotocol/client"
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server"
import {
  MongoCriteriaConverter,
  type Criteria,
} from "@abejarano/ts-mongodb-criteria"
import { CreateScheduleEvent } from "@/Schedule/application/CreateScheduleEvent"
import {
  ScheduleEvent,
  ScheduleEventStatus,
  ScheduleEventType,
  ScheduleEventVisibility,
} from "@/Schedule/domain"
import type { IScheduleEventRepository } from "@/Schedule/domain/interfaces/ScheduleEventRepository.interface"
import type { IChurchRepository } from "@/Church/domain/interfaces/ChurchRepository.interface"
import type { IMemberRepository } from "@/Church/domain/interfaces/MemberRepository.interface"
import type { IChurchDepartmentRepository } from "@/Church/domain/interfaces/ChurchDepartmentRepository.interface"
import { createMcpAgendaTools } from "@/SecuritySystem/infrastructure/mcp/McpAgendaTools"
import { MCP_AGENDA_CREATE_POLICY } from "@/SecuritySystem/infrastructure/mcp/McpAgendaToolPolicy"
import { McpAgendaOperation } from "@/SecuritySystem/domain/McpAgendaOperation"
import { McpToolDenied } from "@/SecuritySystem/infrastructure/mcp/McpToolRegistry"
import { interactionPage } from "@/SecuritySystem/infrastructure/mcp/McpInteractionPage"

const reference = {
  userId: "user-a",
  churchId: "church-a",
  clientId: "client-a",
  grantId: "grant-a",
}
const request = {
  type: ScheduleEventType.SUNDAY_SERVICE,
  title: "Sunday service",
  startsAt: "2027-01-03T13:00:00.000Z",
  endsAt: "2027-01-03T15:00:00.000Z",
  timezone: "America/Sao_Paulo",
  location: { name: "Synthetic temple" },
  director: { memberId: "member-a", name: "Client supplied name" },
  preacher: { name: "Guest preacher" },
  teams: [
    {
      departmentId: "dept-a",
      departmentName: "Client department",
      participants: [{ memberId: "member-a", name: "Wrong name" }],
    },
  ],
  visibility: ScheduleEventVisibility.PUBLIC,
}

describe("Agenda MCP SDK", () => {
  async function fixture() {
    let actor = { ...reference },
      allowed = true,
      failWrite = false,
      completeFails = false,
      memberApproved = true
    let now = new Date("2027-01-01T00:00:00.000Z")
    const drafts = new Map<
      string,
      ReturnType<McpAgendaOperation["toPrimitives"]>
    >()
    const events: ScheduleEvent[] = []
    const owns = (query: object, data: object) =>
      Object.entries(query).every(
        ([key, value]) =>
          Object.hasOwn(data, key) && Reflect.get(data, key) === value
      )
    const operations = {
      create: mock(async (operation: McpAgendaOperation) => {
        const data = operation.toPrimitives()
        drafts.set(data.operationId, data)
      }),
      one: mock(async (query: object) => {
        const data = drafts.get(String(Reflect.get(query, "operationId")))
        return data && owns(query, data)
          ? McpAgendaOperation.fromPrimitives(data)
          : null
      }),
      claim: mock(async (caller: typeof reference, id: string, time: Date) => {
        const data = drafts.get(id)
        if (
          !data ||
          !owns(caller, data) ||
          data.status !== "PENDING" ||
          data.expiresAt <= time
        )
          return false
        const { body: _, purgeAt: __, ...base } = data
        drafts.set(id, { ...base, status: "CONFIRMING" })
        return true
      }),
      complete: mock(
        async (caller: typeof reference, id: string, scheduleId: string) => {
          const data = drafts.get(id)
          if (
            !data ||
            !owns(caller, data) ||
            data.status !== "CONFIRMING" ||
            completeFails
          )
            return false
          drafts.set(id, { ...data, status: "CREATED", scheduleId })
          return true
        }
      ),
      reject: mock(async (caller: typeof reference, id: string) => {
        const data = drafts.get(id)
        if (!data || !owns(caller, data) || data.status !== "CONFIRMING")
          return false
        drafts.set(id, { ...data, status: "REJECTED" })
        return true
      }),
    }
    const member = {
      getMemberId: () => "member-a",
      getName: () => "Synthetic director",
    }
    const department = {
      getDepartmentId: () => "dept-a",
      getName: () => "Synthetic worship team",
    }
    const members = {
      list: mock(async (criteria: Criteria) => {
        const { filter } = new MongoCriteriaConverter().convert(criteria)
        expect(filter["church.churchId"]).toEqual({ $eq: "church-a" })
        expect(filter.status).toEqual({ $eq: "APPROVED" })
        const ids = filter.memberId?.$in
        const results =
          memberApproved && (!ids || ids.includes("member-a")) ? [member] : []
        return { count: results.length, nextPag: null, results }
      }),
    } as unknown as IMemberRepository
    const departments = {
      list: mock(async (criteria: Criteria) => {
        const { filter } = new MongoCriteriaConverter().convert(criteria)
        expect(filter.churchId).toEqual({ $eq: "church-a" })
        expect(filter.isActive).toEqual({ $eq: true })
        const ids = filter.departmentId?.$in
        const results = !ids || ids.includes("dept-a") ? [department] : []
        return { count: results.length, nextPag: null, results }
      }),
    } as unknown as IChurchDepartmentRepository
    const useCase = new CreateScheduleEvent(
      {
        upsert: async (event: ScheduleEvent) => {
          events.push(event)
          if (failWrite) throw new Error("unknown outcome")
        },
      } as IScheduleEventRepository,
      { one: async () => ({}) } as IChurchRepository,
      members,
      departments
    )
    const server = new McpServer({ name: "agenda-test", version: "1.0.0" })
    for (const tool of createMcpAgendaTools(
      operations,
      members,
      departments,
      useCase,
      () => now
    )) {
      tool.register(
        server,
        {
          token: "test",
          clientId: reference.clientId,
          scopes: [MCP_AGENDA_CREATE_POLICY.scope],
        },
        async (_auth, policy) => {
          expect(policy).toEqual(MCP_AGENDA_CREATE_POLICY)
          if (!allowed) throw new McpToolDenied()
          return { ...actor }
        },
        async (work) => work(),
        () => {}
      )
    }
    const [ct, st] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: "agenda-test", version: "1.0.0" })
    await server.connect(st)
    await client.connect(ct)
    const call = (name: string, args: Record<string, unknown>) =>
      client.callTool({ name, arguments: args })
    return {
      client,
      call,
      events,
      operations,
      drafts,
      prepare: () => call("prepare_agenda_event", request),
      confirm: (id: unknown) =>
        call("confirm_agenda_event", { operationId: id }),
      actor: (patch: Partial<typeof reference>) => {
        actor = { ...reference, ...patch }
      },
      allow: (value: boolean) => {
        allowed = value
      },
      expire: () => {
        now = new Date(now.getTime() + 16 * 60 * 1000)
      },
      deactivateMember: () => {
        memberApproved = false
      },
      failWrite: () => {
        failWrite = true
      },
      failReceipt: () => {
        completeFails = true
      },
      close: async () => {
        await client.close()
        await server.close()
      },
    }
  }
  it("uses real create case only after confirmation, resolves actual names, and does not duplicate on replay/concurrent calls", async () => {
    const f = await fixture()
    try {
      expect((await f.client.listTools()).tools.map((t) => t.name)).toEqual([
        "search_agenda_options",
        "prepare_agenda_event",
        "confirm_agenda_event",
      ])
      const found = await f.call("search_agenda_options", {
        kind: "MEMBER",
        name: "Synthetic",
        page: 1,
      })
      expect(found.structuredContent).toEqual({
        kind: "MEMBER",
        results: [{ id: "member-a", name: "Synthetic director" }],
        nextPage: null,
      })
      const prepared = await f.prepare()
      expect(prepared.isError).not.toBe(true)
      const data = prepared.structuredContent!
      expect(data.event).toMatchObject({
        director: { memberId: "member-a", name: "Synthetic director" },
        teams: [
          { departmentId: "dept-a", departmentName: "Synthetic worship team" },
        ],
      })
      expect(data.eventStatusOnCreation).toBe("DRAFT")
      expect(f.events).toHaveLength(0)
      const id = data.operationId
      const responses = await Promise.all([f.confirm(id), f.confirm(id)])
      expect(responses.every((r) => !r.isError)).toBe(true)
      const replay = await f.confirm(id)
      expect(f.events).toHaveLength(1)
      const event = f.events[0]!
      expect(event.toPrimitives()).toMatchObject({
        churchId: "church-a",
        createdByUserId: "user-a",
        status: ScheduleEventStatus.DRAFT,
        title: request.title,
        startsAt: new Date(request.startsAt),
        endsAt: new Date(request.endsAt),
      })
      expect(replay.structuredContent).toEqual({
        operationId: id,
        status: "CREATED",
        scheduleId: event.getScheduleId(),
        eventStatus: "DRAFT",
      })
      expect(f.drafts.get(String(id))).not.toHaveProperty("body")
      f.actor({ grantId: "grant-other" })
      expect((await f.confirm(id)).isError).toBe(true)
    } finally {
      await f.close()
    }
  })
  it("rejects foreign member/department, unknown date zone, tenant arguments, and does not persist an event", async () => {
    const f = await fixture()
    try {
      for (const patch of [
        { director: { memberId: "member-b", name: "Foreign" } },
        {
          teams: [
            {
              departmentId: "dept-b",
              departmentName: "Foreign",
              participants: [],
            },
          ],
        },
        { timezone: "unknown" },
        { endsAt: request.startsAt },
        { churchId: "church-b" },
      ]) {
        expect(
          (await f.call("prepare_agenda_event", { ...request, ...patch }))
            .isError
        ).toBe(true)
      }
      expect(f.drafts.size).toBe(0)
      expect(f.events).toHaveLength(0)
      const id = (await f.prepare()).structuredContent!.operationId
      for (const patch of [
        { clientId: "client-b" },
        { churchId: "church-b" },
        { userId: "user-b" },
        { grantId: "grant-b" },
      ]) {
        f.actor(patch)
        expect((await f.confirm(id)).isError).toBe(true)
      }
      f.actor({})
      f.allow(false)
      expect((await f.confirm(id)).isError).toBe(true)
      f.allow(true)
      f.expire()
      expect((await f.confirm(id)).structuredContent).toMatchObject({
        status: "EXPIRED",
      })
      expect(f.events).toHaveLength(0)
    } finally {
      await f.close()
    }
  })
  it("reports deterministic assignment rejection and retains no participant payload", async () => {
    const f = await fixture()
    try {
      const prepared = await f.prepare()
      const id = prepared.structuredContent!.operationId
      const pending = f.drafts.get(String(id))!
      expect(pending.status).toBe("PENDING")
      expect(pending).toHaveProperty(
        "purgeAt",
        new Date(pending.expiresAt.getTime() + 60 * 60 * 1000)
      )
      f.deactivateMember()
      expect((await f.confirm(id)).structuredContent).toEqual({
        operationId: id,
        status: "REJECTED",
      })
      expect((await f.confirm(id)).structuredContent).toEqual({
        operationId: id,
        status: "REJECTED",
      })
      expect(f.events).toHaveLength(0)
      expect(f.drafts.get(String(id))).not.toHaveProperty("body")
      expect(f.drafts.get(String(id))).not.toHaveProperty("purgeAt")
      const corrected = await f.call("prepare_agenda_event", {
        ...request,
        director: { name: "Guest" },
        teams: [],
      })
      expect(corrected.isError).not.toBe(true)
      expect(
        (await f.confirm(corrected.structuredContent!.operationId))
          .structuredContent
      ).toMatchObject({ status: "CREATED" })
      expect(f.events).toHaveLength(1)
    } finally {
      await f.close()
    }
  })
  it.each(["write", "receipt"])(
    "reports uncertain %s and never repeats the create case",
    async (failure) => {
      const f = await fixture()
      try {
        const id = (await f.prepare()).structuredContent!.operationId
        failure === "write" ? f.failWrite() : f.failReceipt()
        expect((await f.confirm(id)).structuredContent).toEqual({
          operationId: id,
          status: "CONFIRMING",
        })
        expect((await f.confirm(id)).structuredContent).toEqual({
          operationId: id,
          status: "CONFIRMING",
        })
        expect(f.events).toHaveLength(1)
        expect(f.drafts.get(String(id))).not.toHaveProperty("body")
      } finally {
        await f.close()
      }
    }
  )
  it.each(["es", "pt-BR", "en"])(
    "shows separate delegated agenda consent in %s",
    async (language) => {
      const response = interactionPage(
        {
          kind: "consent",
          clientName: "Synthetic",
          churchName: "Synthetic church",
          scopes: [MCP_AGENDA_CREATE_POLICY.scope],
        },
        language,
        "/oauth",
        "/consent"
      )
      expect(response.status).toBe(200)
      const html = await response.text()
      expect(html).toContain('name="scope" value="mcp:agenda:create"')
      expect(html).not.toContain("None of these permissions allows")
      expect(html).toContain(
        language === "en"
          ? "without publishing or sending notifications"
          : language === "es"
            ? "sin publicar ni enviar avisos"
            : "sem publicar nem enviar avisos"
      )
    }
  )
})
