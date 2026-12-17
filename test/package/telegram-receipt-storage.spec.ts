import { describe, expect, it, jest } from "bun:test"
import { PDFDocument } from "pdf-lib"
import { TelegramReceiptStorage } from "@/package/chatbot/services/TelegramReceiptStorage"
import {
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
  MAX_TOTAL_ATTACHMENT_BYTES,
  type TelegramAttachment,
} from "@/package/chatbot/types/TelegramFlow.type"
import {
  JPEG_RECEIPT_BASE64,
  PNG_RECEIPT_BASE64,
  WIDE_PNG_RECEIPT_BASE64,
} from "../fixtures/telegram-receipts"

const attachment = (
  mimeType: string,
  messageId: number
): TelegramAttachment => ({
  fileId: `file-${messageId}`,
  mimeType,
  messageId,
})

const createFixture = (
  downloads: Array<{ mimeType: string; data: string }>,
  uploadFile = jest.fn(async () => "2026/12/receipt.pdf")
) => {
  const downloadFile = jest.fn(async () => downloads.shift()!)
  const service = new TelegramReceiptStorage({ downloadFile }, { uploadFile })
  return { downloadFile, uploadFile, service }
}

describe("TelegramReceiptStorage", () => {
  it("stores one JPEG as a one-page PDF with the original dimensions", async () => {
    const { service, uploadFile } = createFixture([
      { mimeType: "image/jpeg", data: JPEG_RECEIPT_BASE64 },
    ])

    const reference = await service.store([attachment("image/jpeg", 1)])
    const uploaded = uploadFile.mock.calls[0]![0]
    const pdf = await PDFDocument.load(uploaded.data)

    expect(reference).toBe("2026/12/receipt.pdf")
    expect(pdf.getPageCount()).toBe(1)
    expect(pdf.getPage(0).getWidth()).toBe(1)
    expect(pdf.getPage(0).getHeight()).toBe(1)
    expect(uploaded).toMatchObject({
      name: "invoice.pdf",
      mimetype: "application/pdf",
    })
  })

  it("stores one PNG as a one-page PDF", async () => {
    const { service, uploadFile } = createFixture([
      { mimeType: "image/png", data: PNG_RECEIPT_BASE64 },
    ])

    await service.store([attachment("image/png", 1)])
    const pdf = await PDFDocument.load(uploadFile.mock.calls[0]![0].data)

    expect(pdf.getPageCount()).toBe(1)
    expect(pdf.getPage(0).getWidth()).toBe(1)
    expect(pdf.getPage(0).getHeight()).toBe(1)
  })

  it("preserves attachment order and dimensions for mixed image formats", async () => {
    const { service, uploadFile } = createFixture([
      { mimeType: "image/png", data: WIDE_PNG_RECEIPT_BASE64 },
      { mimeType: "image/jpeg", data: JPEG_RECEIPT_BASE64 },
    ])

    await service.store([
      attachment("image/png", 1),
      attachment("image/jpeg", 2),
    ])
    const pdf = await PDFDocument.load(uploadFile.mock.calls[0]![0].data)

    expect(pdf.getPageCount()).toBe(2)
    expect(pdf.getPageIndices()).toEqual([0, 1])
    expect(pdf.getPage(0).getWidth()).toBe(2)
    expect(pdf.getPage(0).getHeight()).toBe(1)
    expect(pdf.getPage(1).getWidth()).toBe(1)
    expect(pdf.getPage(1).getHeight()).toBe(1)
  })

  it("rejects an empty attachment list", async () => {
    const { service, uploadFile } = createFixture([])

    await expect(service.store([])).rejects.toThrow("At least one")
    expect(uploadFile).not.toHaveBeenCalled()
  })

  it("rejects more than the configured attachment limit", async () => {
    const downloads = Array.from({ length: MAX_ATTACHMENTS + 1 }, () => ({
      mimeType: "image/jpeg",
      data: JPEG_RECEIPT_BASE64,
    }))
    const { service, downloadFile, uploadFile } = createFixture(downloads)

    await expect(
      service.store(
        Array.from({ length: MAX_ATTACHMENTS + 1 }, (_, index) =>
          attachment("image/jpeg", index)
        )
      )
    ).rejects.toThrow("Too many")
    expect(downloadFile).not.toHaveBeenCalled()
    expect(uploadFile).not.toHaveBeenCalled()
  })

  it("rejects an unsupported format before downloading", async () => {
    const { service, downloadFile, uploadFile } = createFixture([])

    await expect(
      service.store([attachment("application/pdf", 1)])
    ).rejects.toThrow("Unsupported")
    expect(downloadFile).not.toHaveBeenCalled()
    expect(uploadFile).not.toHaveBeenCalled()
  })

  it("rejects a downloaded image over the per-file limit", async () => {
    const oversized = Buffer.alloc(MAX_ATTACHMENT_BYTES + 1).toString("base64")
    const { service, uploadFile } = createFixture([
      { mimeType: "image/jpeg", data: oversized },
    ])

    await expect(service.store([attachment("image/jpeg", 1)])).rejects.toThrow(
      "too large"
    )
    expect(uploadFile).not.toHaveBeenCalled()
  })

  it("rejects downloaded images over the accumulated limit", async () => {
    const validJpeg = Buffer.from(JPEG_RECEIPT_BASE64, "base64")
    const attachmentBytes = Math.floor(MAX_TOTAL_ATTACHMENT_BYTES / 5) + 1
    const attachmentData = Buffer.concat([
      validJpeg,
      Buffer.alloc(attachmentBytes - validJpeg.byteLength),
    ]).toString("base64")
    const downloads = Array.from({ length: 5 }, () => ({
      mimeType: "image/jpeg",
      data: attachmentData,
    }))
    const { service, uploadFile } = createFixture(downloads)

    await expect(
      service.store(
        Array.from({ length: 5 }, (_, index) => attachment("image/jpeg", index))
      )
    ).rejects.toThrow("too large")
    expect(uploadFile).not.toHaveBeenCalled()
  })

  it("rejects corrupt images without uploading a PDF", async () => {
    const { service, uploadFile } = createFixture([
      {
        mimeType: "image/jpeg",
        data: Buffer.from("not an image").toString("base64"),
      },
    ])

    await expect(
      service.store([attachment("image/jpeg", 1)])
    ).rejects.toBeDefined()
    expect(uploadFile).not.toHaveBeenCalled()
  })

  it("propagates download errors without uploading a PDF", async () => {
    const downloadError = new Error("download failed")
    const downloadFile = jest.fn(async () => {
      throw downloadError
    })
    const uploadFile = jest.fn(async () => "receipt.pdf")
    const service = new TelegramReceiptStorage({ downloadFile }, { uploadFile })

    await expect(service.store([attachment("image/jpeg", 1)])).rejects.toBe(
      downloadError
    )
    expect(uploadFile).not.toHaveBeenCalled()
  })

  it("propagates storage errors", async () => {
    const storageError = new Error("storage failed")
    const uploadFile = jest.fn(async () => {
      throw storageError
    })
    const { service } = createFixture(
      [{ mimeType: "image/jpeg", data: JPEG_RECEIPT_BASE64 }],
      uploadFile
    )

    await expect(service.store([attachment("image/jpeg", 1)])).rejects.toBe(
      storageError
    )
  })
})
