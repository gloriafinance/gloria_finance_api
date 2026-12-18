import { describe, expect, it, jest } from "bun:test"
import { PDFDocument } from "pdf-lib"
import sharp = require("sharp")
import {
  MAX_PURCHASE_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
  MAX_TOTAL_ATTACHMENT_BYTES,
  type TelegramAttachment,
} from "@/package/chatbot/types/TelegramFlow.type"
import {
  MAX_RECEIPT_PIXELS_PER_IMAGE,
  MAX_RECEIPT_PIXELS_TOTAL,
  TelegramReceiptStorage,
} from "@/package/chatbot/services/TelegramReceiptStorage"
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
    const pdf = await PDFDocument.load(await uploaded.arrayBuffer())

    expect(reference).toBe("2026/12/receipt.pdf")
    expect(uploadFile).toHaveBeenCalledTimes(1)
    expect("data" in uploaded).toBe(false)
    expect(JSON.stringify(uploaded)).not.toContain("%PDF")
    expect(uploaded.type).toBe("application/pdf")
    expect(pdf.getPageCount()).toBe(1)
    expect(pdf.getPage(0).getWidth()).toBe(1)
    expect(pdf.getPage(0).getHeight()).toBe(1)
    expect(uploaded).toMatchObject({
      name: "invoice.pdf",
      type: "application/pdf",
    })
  })

  it("stores one PNG as a one-page PDF", async () => {
    const { service, uploadFile } = createFixture([
      { mimeType: "image/png", data: PNG_RECEIPT_BASE64 },
    ])

    await service.store([attachment("image/png", 1)])
    const pdf = await PDFDocument.load(
      await uploadFile.mock.calls[0]![0].arrayBuffer()
    )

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
    const pdf = await PDFDocument.load(
      await uploadFile.mock.calls[0]![0].arrayBuffer()
    )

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
    const downloads = Array.from(
      { length: MAX_PURCHASE_ATTACHMENTS + 1 },
      () => ({
        mimeType: "image/jpeg",
        data: JPEG_RECEIPT_BASE64,
      })
    )
    const { service, downloadFile, uploadFile } = createFixture(downloads)

    await expect(
      service.store(
        Array.from({ length: MAX_PURCHASE_ATTACHMENTS + 1 }, (_, index) =>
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

  it("rejects a corrupt PNG without uploading a PDF", async () => {
    const { service, uploadFile } = createFixture([
      {
        mimeType: "image/png",
        data: Buffer.from("not a PNG").toString("base64"),
      },
    ])

    await expect(
      service.store([attachment("image/png", 1)])
    ).rejects.toBeDefined()
    expect(uploadFile).not.toHaveBeenCalled()
  })

  it("rejects a JPEG truncated after a valid header", async () => {
    const completeJpeg = Buffer.from(JPEG_RECEIPT_BASE64, "base64")
    const scanStart = completeJpeg.indexOf(Buffer.from([0xff, 0xda]))
    const scanLength = completeJpeg.readUInt16BE(scanStart + 2)
    const truncatedJpeg = completeJpeg.subarray(0, scanStart + 2 + scanLength)
    const metadata = await sharp(truncatedJpeg).metadata()
    expect(metadata).toMatchObject({ format: "jpeg", width: 1, height: 1 })
    const { service, uploadFile } = createFixture([
      {
        mimeType: "image/jpeg",
        data: truncatedJpeg.toString("base64"),
      },
    ])

    await expect(
      service.store([attachment("image/jpeg", 1)])
    ).rejects.toBeDefined()
    expect(uploadFile).not.toHaveBeenCalled()
  })

  it("does not upload a partial PDF when the last image fails", async () => {
    const { service, uploadFile } = createFixture([
      { mimeType: "image/jpeg", data: JPEG_RECEIPT_BASE64 },
      {
        mimeType: "image/png",
        data: Buffer.from("not a PNG").toString("base64"),
      },
    ])

    await expect(
      service.store([attachment("image/jpeg", 1), attachment("image/png", 2)])
    ).rejects.toBeDefined()
    expect(uploadFile).not.toHaveBeenCalled()
  })

  it("rejects an image whose real format differs from the declared MIME", async () => {
    const { service, uploadFile } = createFixture([
      { mimeType: "image/jpeg", data: PNG_RECEIPT_BASE64 },
    ])

    await expect(service.store([attachment("image/jpeg", 1)])).rejects.toThrow(
      "does not match"
    )
    expect(uploadFile).not.toHaveBeenCalled()
  })

  it("rejects an image over the per-image pixel limit before decoding it", async () => {
    const oversizedDimensions = Buffer.from(PNG_RECEIPT_BASE64, "base64")
    oversizedDimensions.writeUInt32BE(MAX_RECEIPT_PIXELS_PER_IMAGE + 1, 16)
    const { service, uploadFile } = createFixture([
      {
        mimeType: "image/png",
        data: oversizedDimensions.toString("base64"),
      },
    ])

    await expect(service.store([attachment("image/png", 1)])).rejects.toThrow(
      "pixel limit"
    )
    expect(uploadFile).not.toHaveBeenCalled()
  })

  it("rejects a set of images over the accumulated pixel budget", async () => {
    const width = 2500
    const height = Math.floor(MAX_RECEIPT_PIXELS_TOTAL / 4 / width) + 1
    const imageData = await sharp({
      create: {
        width,
        height,
        channels: 3,
        background: { r: 255, g: 255, b: 255 },
      },
    })
      .png()
      .toBuffer()
    const metadata = await sharp(imageData).metadata()
    const pixelsPerImage = metadata.width! * metadata.height!
    expect(metadata.format).toBe("png")
    expect(pixelsPerImage).toBeLessThan(MAX_RECEIPT_PIXELS_PER_IMAGE)
    expect(pixelsPerImage * 4).toBeGreaterThan(MAX_RECEIPT_PIXELS_TOTAL)

    const downloads = Array.from({ length: 4 }, () => ({
      mimeType: "image/png",
      data: imageData.toString("base64"),
    }))
    const { service, uploadFile } = createFixture(downloads)

    await expect(
      service.store(
        Array.from({ length: 4 }, (_, index) => attachment("image/png", index))
      )
    ).rejects.toThrow("Telegram receipt images exceed the pixel limit")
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
