import { StorageProviderService } from "@/Shared/infrastructure"
import type { IStorageService } from "@/Shared/domain"
import { PDFDocument } from "pdf-lib"
import { TelegramChatBotService } from "./ChatBot.service"
import {
  ATTACHMENT_MIME_TYPES,
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
  MAX_TOTAL_ATTACHMENT_BYTES,
  type TelegramAttachment,
} from "../types/TelegramFlow.type"

type TelegramAttachmentDownloader = Pick<TelegramChatBotService, "downloadFile">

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
      data: Buffer.from(pdfBytes),
      name: "invoice.pdf",
      mimetype: "application/pdf",
    })
  }

  private validateAttachments(attachments: TelegramAttachment[]): void {
    if (!Array.isArray(attachments) || attachments.length === 0) {
      throw new Error("At least one Telegram attachment is required")
    }
    if (attachments.length > MAX_ATTACHMENTS) {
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
