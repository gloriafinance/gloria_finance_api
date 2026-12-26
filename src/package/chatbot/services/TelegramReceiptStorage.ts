import { StorageProviderService } from "@/Shared/infrastructure"
import type { IStorageService } from "@/Shared/domain"
import { PDFDocument } from "pdf-lib"
import sharp = require("sharp")
import { TelegramChatBotService } from "./ChatBot.service"
import {
  ATTACHMENT_MIME_TYPES,
  MAX_PURCHASE_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
  MAX_TOTAL_ATTACHMENT_BYTES,
  type TelegramAttachment,
} from "../types/TelegramFlow.type"

type TelegramAttachmentDownloader = Pick<TelegramChatBotService, "downloadFile">

export const MAX_RECEIPT_PIXELS_PER_IMAGE = 12_000_000
export const MAX_RECEIPT_PIXELS_TOTAL = 24_000_000

async function validateTelegramReceiptImage(
  imageData: Buffer,
  mimeType: string,
  totalPixels: number,
  maxSide?: number
): Promise<number> {
  const expectedFormat = mimeType === "image/jpeg" ? "jpeg" : "png"
  const image = sharp(imageData, {
    failOn: "warning",
    limitInputPixels: MAX_RECEIPT_PIXELS_PER_IMAGE,
  })
  const metadata = await image.metadata()
  const { format, width, height } = metadata

  if (format !== expectedFormat) {
    throw new Error("Telegram attachment MIME does not match content")
  }
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width <= 0 ||
    height <= 0
  ) {
    throw new Error("Telegram receipt image dimensions are invalid")
  }

  if (maxSide !== undefined && (width > maxSide || height > maxSide)) {
    throw new Error("Telegram receipt image exceeds the dimension limit")
  }

  const pixels = width * height
  if (pixels > MAX_RECEIPT_PIXELS_PER_IMAGE) {
    throw new Error("Telegram receipt image exceeds the pixel limit")
  }
  if (totalPixels + pixels > MAX_RECEIPT_PIXELS_TOTAL) {
    throw new Error("Telegram receipt images exceed the pixel limit")
  }

  await image.raw().toBuffer()
  return pixels
}

export async function validateTelegramIncomeReceipt(
  imageData: Buffer,
  mimeType: string
): Promise<void> {
  if (mimeType === "image/png") {
    // Sharp can decode the default frame of an APNG as if it were a static PNG.
    // Walk the PNG chunks and reject the animation control chunk.
    for (let offset = 8; offset + 12 <= imageData.length;) {
      const chunkType = imageData.toString("ascii", offset + 4, offset + 8)
      if (chunkType === "acTL") throw new Error("Animated Telegram receipt")
      if (chunkType === "IEND") break
      offset += imageData.readUInt32BE(offset) + 12
    }
  }

  // Gloria Assistance accepts at most 8192 pixels per side.
  await validateTelegramReceiptImage(imageData, mimeType, 0, 8192)
}

export class TelegramReceiptStorage {
  constructor(
    private readonly bot: TelegramAttachmentDownloader = new TelegramChatBotService(),
    private readonly storage: Pick<
      IStorageService,
      "uploadFile"
    > = StorageProviderService.getInstance()
  ) {}

  async store(attachments: TelegramAttachment[]): Promise<string> {
    this.validateAttachments(attachments)

    const pdf = await PDFDocument.create()
    let totalBytes = 0
    let totalPixels = 0

    for (const attachment of attachments) {
      const downloaded = await this.bot.downloadFile(attachment)
      if (
        downloaded.mimeType !== attachment.mimeType ||
        !ATTACHMENT_MIME_TYPES.includes(downloaded.mimeType)
      ) {
        throw new Error("Unsupported Telegram attachment")
      }

      const imageData = this.decodeBase64(downloaded.data)
      if (imageData.byteLength > MAX_ATTACHMENT_BYTES) {
        throw new Error("Telegram attachment too large")
      }

      totalBytes += imageData.byteLength
      if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
        throw new Error("Telegram attachments too large")
      }

      totalPixels += await validateTelegramReceiptImage(
        imageData,
        downloaded.mimeType,
        totalPixels
      )

      const image =
        downloaded.mimeType === "image/jpeg"
          ? await pdf.embedJpg(imageData)
          : await pdf.embedPng(imageData)
      const page = pdf.addPage([image.width, image.height])
      page.drawImage(image, {
        x: 0,
        y: 0,
        width: image.width,
        height: image.height,
      })
    }

    const pdfBytes = await pdf.save()
    return await this.storage.uploadFile({
      name: "invoice.pdf",
      type: "application/pdf",
      arrayBuffer: async () =>
        pdfBytes.buffer.slice(
          pdfBytes.byteOffset,
          pdfBytes.byteOffset + pdfBytes.byteLength
        ),
    })
  }

  private validateAttachments(attachments: TelegramAttachment[]): void {
    if (!Array.isArray(attachments) || attachments.length === 0) {
      throw new Error("At least one Telegram attachment is required")
    }
    if (attachments.length > MAX_PURCHASE_ATTACHMENTS) {
      throw new Error("Too many Telegram attachments")
    }
    if (
      attachments.some(
        (attachment) => !ATTACHMENT_MIME_TYPES.includes(attachment.mimeType)
      )
    ) {
      throw new Error("Unsupported Telegram attachment")
    }
  }

  private decodeBase64(data: string): Buffer {
    if (
      typeof data !== "string" ||
      data.length === 0 ||
      data.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(data)
    ) {
      throw new Error("Invalid Telegram attachment data")
    }

    const buffer = Buffer.from(data, "base64")
    if (
      buffer.length === 0 ||
      buffer.toString("base64").replace(/=+$/, "") !== data.replace(/=+$/, "")
    ) {
      throw new Error("Invalid Telegram attachment data")
    }
    return buffer
  }
}
