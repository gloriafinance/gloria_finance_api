import { FinancialMonthValidator } from "@/ConsolidatedFinancial/applications"
import { RecordPurchase } from "@/Purchases/applications/RecordPurchase"
import { RegisterCreditPurchases } from "@/Purchases/applications/RegisterCreditPurchases"
import { afterEach, describe, expect, it, jest } from "bun:test"
import { PurchaseController } from "@/Purchases/infrastructure/http/controllers/Purchase.controller"
import * as PdfMergeService from "@/Purchases/infrastructure/services/MergePdfFiles.service"
import { StorageProviderService } from "@/Shared/infrastructure"

function response() {
  return {
    status: jest.fn().mockReturnThis(),
    send: jest.fn(),
  }
}

describe("PurchaseController sessionId boundary", () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it("rejects sessionId before merging or uploading a manual purchase invoice", async () => {
    const mergePdfFiles = jest
      .spyOn(PdfMergeService, "mergePdfFilesService")
      .mockResolvedValue(undefined as never)
    const uploadFile = jest.fn()
    jest
      .spyOn(StorageProviderService, "getInstance")
      .mockReturnValue({ uploadFile, deleteFile: jest.fn() } as never)
    const res = response()

    await new PurchaseController().record(
      { sessionId: "internal-session" } as never,
      {
        auth: { churchId: "church-1", name: "user-1" },
        files: { file: { originalname: "voucher.pdf" } },
      } as never,
      res as never
    )

    expect(mergePdfFiles).not.toHaveBeenCalled()
    expect(uploadFile).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(400)
  })

  it("rejects sessionId before merging or uploading a credit purchase invoice", async () => {
    const mergePdfFiles = jest
      .spyOn(PdfMergeService, "mergePdfFilesService")
      .mockResolvedValue(undefined as never)
    const uploadFile = jest.fn()
    jest
      .spyOn(StorageProviderService, "getInstance")
      .mockReturnValue({ uploadFile, deleteFile: jest.fn() } as never)
    const res = response()

    await new PurchaseController().creditPurchases(
      { sessionId: "internal-session" } as never,
      {
        auth: { churchId: "church-1", name: "user-1" },
        files: { file: { originalname: "voucher.pdf" } },
      } as never,
      res as never
    )

    expect(mergePdfFiles).not.toHaveBeenCalled()
    expect(uploadFile).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(400)
  })
  it("keeps manual and credit payload preparation, original file and server actor", async () => {
    const cash = jest
      .spyOn(RecordPurchase.prototype, "execute")
      .mockResolvedValue(undefined as never)
    const credit = jest
      .spyOn(RegisterCreditPurchases.prototype, "execute")
      .mockResolvedValue(undefined as never)
    const month = jest
      .spyOn(FinancialMonthValidator.prototype, "validate")
      .mockResolvedValue(undefined as never)
    const uploadFile = jest.fn(async () => "stored/invoice.png")
    jest
      .spyOn(StorageProviderService, "getInstance")
      .mockReturnValue({ uploadFile, deleteFile: jest.fn() } as never)
    const invoice = new File(["synthetic receipt"], "receipt.png", {
      type: "image/png",
    })
    const req = {
      auth: { churchId: "church-1", name: "actor" },
      files: { file: invoice },
    } as never
    const payload = {
      purchaseDate: new Date("2026-12-02T12:00:00Z"),
      total: 20,
      tax: 0,
      description: "Purchase",
      items: [{ name: "Item", quantity: 1, price: 20 }],
      costCenterId: "center",
      availabilityAccountId: "account",
      financialConceptId: "concept",
    }
    const cashResponse = response()
    await new PurchaseController().record(payload, req, cashResponse as never)
    expect(uploadFile).toHaveBeenCalledWith(invoice)
    expect(month).toHaveBeenCalledWith({
      churchId: "church-1",
      month: 12,
      year: 2026,
    })
    expect(cash).toHaveBeenCalledWith({
      ...payload,
      churchId: "church-1",
      createdBy: "actor",
      invoice: "stored/invoice.png",
    })
    expect(cashResponse.status).toHaveBeenCalledWith(201)
    const creditPayload = {
      ...payload,
      supplierId: "supplier",
      taxDocument: { type: "INVOICE", date: payload.purchaseDate },
      installments: [{ amount: 20, dueDate: payload.purchaseDate }],
    }
    const creditResponse = response()
    await new PurchaseController().creditPurchases(
      creditPayload as never,
      req,
      creditResponse as never
    )
    expect(credit).toHaveBeenCalledWith({
      ...creditPayload,
      churchId: "church-1",
      createdBy: "actor",
      invoice: "stored/invoice.png",
    })
    expect(creditResponse.status).toHaveBeenCalledWith(201)
  })
})
