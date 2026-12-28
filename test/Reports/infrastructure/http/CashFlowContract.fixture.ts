import { describe, expect, it, mock, spyOn } from "bun:test"
import path from "node:path"
import type {
  NextFunction,
  ServerRequest,
  ServerResponse,
} from "bun-platform-kit"
import type { AuthenticatedRequest } from "@/Shared/infrastructure"
import {
  CashFlowQueryValidator,
  CashFlowBucketDetailsValidator,
  CashFlowExportQueryValidator,
  type CashFlowQuery,
} from "@/Reports/infrastructure/http/validators/CashFlowQuery.validator"
import { CashFlowMongoRepository } from "@/Reports/infrastructure/persistence/CashFlowMongoRepository"
import { GenerateCashFlowReportExport } from "@/Reports/applications/GenerateCashFlowReportExport"
import type { CashFlowReportResult } from "@/Reports/domain"

// The HTML adapter imports APP_DIR from the HTTP entry point. Follow the
// existing controller test pattern and prevent application bootstrap/I/O.
const projectRoot = path.resolve(import.meta.dir, "../../../..")
mock.module(path.join(projectRoot, "src/app.ts"), () => ({
  APP_DIR: path.join(projectRoot, "src"),
}))

const validQuery = {
  startDate: "2026-12-01",
  endDate: "2026-12-31",
  symbol: "R$",
  groupBy: "day",
  format: "csv",
}
const query: CashFlowQuery = {
  startDate: new Date("2026-12-01T00:00:00.000Z"),
  endDate: new Date("2026-12-31T23:59:59.999Z"),
  symbol: "R$",
  groupBy: "day",
}
const auth = (churchId: unknown = "synthetic") =>
  ({ auth: { churchId, lang: "en" } }) as AuthenticatedRequest

function response() {
  const send = mock((_data: unknown) => undefined)
  const download = mock((_path: string, _name: string) => undefined)
  const status = mock((_code: number) => ({ send }))
  return {
    server: { status, download } as unknown as ServerResponse,
    status,
    send,
    download,
  }
}

const validators = [
  CashFlowQueryValidator,
  CashFlowBucketDetailsValidator,
  CashFlowExportQueryValidator,
]

describe("Cash flow HTTP contract", () => {
  it("all existing routes require exact currency and strict UTC calendar dates", async () => {
    for (const validator of validators) {
      const req = {
        query: {
          ...validQuery,
          includeProjection: "true",
          projectionBuckets: "3",
        },
      } as unknown as ServerRequest
      const out = response()
      const next = mock(() => undefined)
      await validator(req, out.server, next as NextFunction)
      expect(next).toHaveBeenCalledTimes(1)
      expect(out.status).not.toHaveBeenCalled()
      expect(req.query).toMatchObject({
        startDate: query.startDate,
        endDate: query.endDate,
        symbol: "R$",
        groupBy: "day",
        includeProjection: true,
        projectionBuckets: 3,
      })
      expect(req.query?.churchId).toBeUndefined()
      if (validator === CashFlowExportQueryValidator)
        expect(req.query?.format).toBe("csv")

      for (const invalid of [
        { symbol: undefined },
        { symbol: "" },
        { symbol: " R$" },
        { symbol: ["R$"] },
        { startDate: "2026-02-30" },
        { endDate: "2026-12-31T00:00:00Z" },
        { startDate: "2026-1-01" },
        { endDate: "2026-11-30" },
        { groupBy: ["day"] },
        { groupBy: "quarter" },
      ]) {
        const invalidReq = {
          query: { ...validQuery, ...invalid },
        } as unknown as ServerRequest
        const invalidOut = response()
        const invalidNext = mock(() => undefined)
        await validator(
          invalidReq,
          invalidOut.server,
          invalidNext as NextFunction
        )
        expect(invalidOut.status).toHaveBeenCalledWith(422)
        expect(invalidNext).not.toHaveBeenCalled()
      }
    }
  })

  it("rejects explicit selector mismatch or absent auth tenant before any repository or export action", async () => {
    const { CashFlowController } =
      await import("@/Reports/infrastructure/http/controllers/CashFlow.controller")
    const controller = new CashFlowController()
    const getRepo = spyOn(CashFlowMongoRepository, "getInstance")
    const generate = spyOn(GenerateCashFlowReportExport.prototype, "execute")
    try {
      for (const [selector, request] of [
        ["other", auth()],
        ["", auth()],
        [null, auth()],
        [["synthetic"], auth()],
        [undefined, auth(null)],
        ["synthetic", auth("")],
        ["synthetic", auth(["synthetic"])],
      ] as const) {
        const forged = { ...query, churchId: selector, format: "csv" as const }
        for (const route of [
          controller.report,
          controller.details,
          controller.export,
        ]) {
          const out = response()
          await route.call(controller, forged, request, out.server)
          expect(out.status).toHaveBeenCalledWith(403)
          expect(out.download).not.toHaveBeenCalled()
        }
      }
      expect(getRepo).not.toHaveBeenCalled()
      expect(generate).not.toHaveBeenCalled()
    } finally {
      getRepo.mockRestore()
      generate.mockRestore()
    }
  })

  it("uses auth tenant for valid report, details and export with omitted or matching selector", async () => {
    const { CashFlowController } =
      await import("@/Reports/infrastructure/http/controllers/CashFlow.controller")
    const controller = new CashFlowController()
    const repo = CashFlowMongoRepository.getInstance()
    const report: CashFlowReportResult = {
      coverage: { excludedLegacyMissingSymbolBeforeStart: 1, excludedLegacyMissingSymbolInRange: 0 },
      summary: {
        openingBalance: 0,
        entries: 0,
        exits: 0,
        net: 0,
        closingBalance: 0,
      },
      series: [],
      projection: {
        status: "unavailable",
        historicalMonthCount: 0,
        buckets: [],
      },
    }
    const reportSpy = spyOn(repo, "getCashFlowDirectReport").mockResolvedValue(
      report
    )
    const detailsSpy = spyOn(
      repo,
      "getCashFlowBucketDetails"
    ).mockResolvedValue([])
    const generate = spyOn(
      GenerateCashFlowReportExport.prototype,
      "execute"
    ).mockResolvedValue({
      path: "/synthetic/never-written.csv",
      filename: "synthetic.csv",
    })
    try {
      for (const selector of [undefined, "synthetic"]) {
        const input = { ...query, churchId: selector, format: "csv" as const }
        const reportOut = response()
        await controller.report(input, auth(), reportOut.server)
        expect(reportOut.status).toHaveBeenCalledWith(200)
        expect(reportOut.send.mock.calls[0]?.[0]).toMatchObject({
          filters: { symbol: "R$" },
          summary: report.summary,
          messages: expect.arrayContaining([expect.stringContaining("2026")]),
        })
        const detailsOut = response()
        await controller.details(input, auth(), detailsOut.server)
        expect(detailsOut.status).toHaveBeenCalledWith(200)
        const exportOut = response()
        await controller.export(input, auth(), exportOut.server)
        expect(exportOut.download).toHaveBeenCalledTimes(1)
      }
      expect(reportSpy).toHaveBeenCalledTimes(2)
      expect(detailsSpy).toHaveBeenCalledTimes(2)
      expect(generate).toHaveBeenCalledTimes(2)
      for (const spy of [reportSpy, detailsSpy, generate]) {
        for (const [argument] of spy.mock.calls) {
          expect(argument).toMatchObject({
            churchId: "synthetic",
            symbol: "R$",
          })
        }
      }
    } finally {
      reportSpy.mockRestore()
      detailsSpy.mockRestore()
      generate.mockRestore()
    }
  })
})
