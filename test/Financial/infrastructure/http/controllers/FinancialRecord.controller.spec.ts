import { afterEach, describe, expect, it, jest } from "bun:test"
import { FinancialRecordController } from "@/Financial/infrastructure/http/controllers/FinancialRecord.controller"
import { FindFinancialConceptByChurchIdAndFinancialConceptId } from "@/FinanceConfig/applications"
import { SearchAvailabilityAccount } from "@/FinanceConfig/applications"
import {
  FinancialConcept,
  AvailabilityAccount,
  AccountType,
  ConceptType,
  StatementCategory,
} from "@/Financial/domain"
import { CreateFinancialRecordJob } from "@/Financial/applications/jobs/CreateFinancialRecord.job"
import { StorageProviderService } from "@/Shared/infrastructure"
import { GenericException } from "@/Shared/domain"
import { QueueService } from "@/package/queue/infrastructure"
import { FinancialMonthValidator } from "@/ConsolidatedFinancial/applications/FinancialMonthValidator"

function concept() {
  return FinancialConcept.fromPrimitives({
    financialConceptId: "concept-1",
    name: "Tithe",
    description: "Tithe",
    active: true,
    type: ConceptType.INCOME,
    statementCategory: StatementCategory.REVENUE,
    churchId: "church-1",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    affectsCashFlow: true,
    affectsResult: true,
    affectsBalance: false,
    isOperational: true,
  })
}

function response(firstSendError = false) {
  const send = jest
    .fn()
    .mockImplementationOnce(() => {
      if (firstSendError) throw new Error("response failed")
      return undefined
    })
    .mockReturnValue(undefined)
  return {
    status: jest.fn().mockReturnThis(),
    send,
  }
}

function requestBody() {
  return {
    financialConceptId: "concept-1",
    availabilityAccountId: "account-1",
    amount: 100,
    date: new Date("2026-10-15T00:00:00.000Z"),
  }
}

describe("FinancialRecordController voucher cleanup", () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  function setup(uploadFileResult?: string) {
    jest
      .spyOn(FinancialMonthValidator.prototype, "validate")
      .mockResolvedValue(undefined)
    jest
      .spyOn(
        FindFinancialConceptByChurchIdAndFinancialConceptId.prototype,
        "execute"
      )
      .mockResolvedValue(concept())
    jest
      .spyOn(SearchAvailabilityAccount.prototype, "execute")
      .mockResolvedValue(
        AvailabilityAccount.fromPrimitives({
          churchId: "church-1",
          availabilityAccountId: "account-1",
          accountName: "Synthetic",
          accountType: AccountType.CASH,
          active: true,
          balance: 0,
          symbol: "R$",
          lastUpdate: null,
          createdAt: new Date(),
        })
      )
    const deleteFile = jest.fn().mockResolvedValue(undefined)
    const uploadFile = jest.fn().mockResolvedValue(uploadFileResult)
    jest
      .spyOn(StorageProviderService, "getInstance")
      .mockReturnValue({ uploadFile, deleteFile } as never)
    jest
      .spyOn(QueueService, "getInstance")
      .mockReturnValue({ dispatch: jest.fn() } as never)
    return { uploadFile, deleteFile }
  }

  it("deletes only the file uploaded during the request when the operation fails", async () => {
    const { deleteFile } = setup("uploaded-key")
    jest
      .spyOn(CreateFinancialRecordJob.prototype, "handle")
      .mockRejectedValue(new GenericException("failed"))
    const res = response()

    await new FinancialRecordController().financialRecordController(
      requestBody() as never,
      {
        auth: { churchId: "church-1", name: "Authenticated actor" },
        files: { file: { originalname: "voucher.pdf" } },
      } as never,
      res as never
    )

    expect(deleteFile).toHaveBeenCalledTimes(1)
    expect(deleteFile).toHaveBeenCalledWith("uploaded-key")
  })

  it("does not delete anything when no voucher was uploaded", async () => {
    const { deleteFile } = setup()
    jest
      .spyOn(CreateFinancialRecordJob.prototype, "handle")
      .mockRejectedValue(new GenericException("failed"))
    const res = response()

    await new FinancialRecordController().financialRecordController(
      requestBody() as never,
      { auth: { churchId: "church-1", name: "Authenticated actor" } } as never,
      res as never
    )

    expect(deleteFile).not.toHaveBeenCalled()
  })

  it("does not delete an uploaded voucher after the operation was confirmed", async () => {
    const { deleteFile } = setup("uploaded-key")
    jest
      .spyOn(CreateFinancialRecordJob.prototype, "handle")
      .mockResolvedValue(undefined)
    const res = response(true)

    await new FinancialRecordController().financialRecordController(
      requestBody() as never,
      {
        auth: { churchId: "church-1", name: "Authenticated actor" },
        files: { file: { originalname: "voucher.pdf" } },
      } as never,
      res as never
    )

    expect(deleteFile).not.toHaveBeenCalled()
  })
})
