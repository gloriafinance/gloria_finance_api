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
})
