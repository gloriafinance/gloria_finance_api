import { afterEach, describe, expect, it, jest } from "bun:test"
import { FinancialRecordJobController } from "@/Financial/infrastructure/http/controllers/FinancialRecordJob.controller"
import { FinancialMonthValidator } from "@/ConsolidatedFinancial/applications"
import { FinancialYearMongoRepository } from "@/ConsolidatedFinancial/infrastructure"
import { QueueService } from "@/package/queue/infrastructure"
import { QueueName } from "@/package/queue/domain"

function response() {
  return {
    status: jest.fn().mockReturnThis(),
    send: jest.fn().mockReturnThis(),
  }
}

describe("FinancialRecordJobController rebuild restrictions", () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it.each(["rebuildAvailabilityAccount", "rebuildCostCentral"] as const)(
    "%s rejects an open period without dispatching a rebuild",
    async (method) => {
      jest.spyOn(FinancialYearMongoRepository, "getInstance").mockReturnValue({
        one: jest.fn().mockResolvedValue({ isClosed: () => false }),
      } as never)
      const dispatch = jest.fn()
      jest
        .spyOn(QueueService, "getInstance")
        .mockReturnValue({ dispatch } as never)
      const validateClosed = jest.spyOn(
        FinancialMonthValidator.prototype,
        "validateClosed"
      )
      const res = response()

      await new FinancialRecordJobController()[method](
        { month: 10, year: 2026 },
        { auth: { churchId: "church-1" } } as never,
        res as never
      )

      expect(validateClosed).toHaveBeenCalledWith({
        churchId: "church-1",
        month: 10,
        year: 2026,
      })
      expect(dispatch).not.toHaveBeenCalled()
    }
  )

  it("dispatches the rebuild for a closed period", async () => {
    jest.spyOn(FinancialYearMongoRepository, "getInstance").mockReturnValue({
      one: jest.fn().mockResolvedValue({ isClosed: () => true }),
    } as never)
    const dispatch = jest.fn()
    jest
      .spyOn(QueueService, "getInstance")
      .mockReturnValue({ dispatch } as never)
    const res = response()

    await new FinancialRecordJobController().rebuildCostCentral(
      { month: 10, year: 2026 },
      { auth: { churchId: "church-1" } } as never,
      res as never
    )

    expect(dispatch).toHaveBeenCalledWith(
      QueueName.RebuildCostCenterMasterJob,
      { churchId: "church-1", month: 10, year: 2026 }
    )
    expect(res.status).toHaveBeenCalledWith(200)
  })
})
