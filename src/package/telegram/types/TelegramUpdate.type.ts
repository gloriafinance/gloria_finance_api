import type { TelegramEvent } from "./TelegramFlow.type"

type Sender = {
  id?: number | string
  is_bot?: boolean
  first_name?: string
  language_code?: string
}
type Chat = { id?: number | string; type?: string }
type Photo = {
  file_id: string
  width: number
  height: number
  file_size?: number
}

export type TelegramMessage = {
  message_id?: number
  from?: Sender
  chat?: Chat
  text?: string
  caption?: string
  photo?: Photo[]
  document?: { file_id: string; mime_type?: string; file_size?: number }
}

export type TelegramUpdate = {
  update_id?: number
  message?: TelegramMessage
  callback_query?: {
    id: string
    from?: Sender
    message?: TelegramMessage
    data?: string
  }
}

const largestPhoto = (photos: unknown): Photo | undefined => {
  if (!Array.isArray(photos)) return undefined
  return photos
    .filter(
      (photo): photo is Photo =>
        typeof photo === "object" &&
        photo !== null &&
        typeof (photo as Photo).file_id === "string" &&
        typeof (photo as Photo).width === "number" &&
        typeof (photo as Photo).height === "number"
    )
    .reduce<Photo | undefined>(
      (best, next) =>
        !best || next.width * next.height > best.width * best.height
          ? next
          : best,
      undefined
    )
}

export function toTelegramEvent(
  update: TelegramUpdate | undefined | null
): TelegramEvent | undefined {
  if (!update) return undefined
  const callback = update.callback_query
  const message = callback ? callback.message : update.message
  const sender = callback ? callback.from : message?.from
  if (
    !message ||
    !sender ||
    sender.is_bot ||
    message.chat?.type !== "private" ||
    message.chat.id == null ||
    sender.id == null ||
    !Number.isSafeInteger(update.update_id) ||
    !Number.isSafeInteger(message.message_id)
  ) {
    return undefined
  }

  const event: TelegramEvent = {
    updateId: update.update_id!,
    chatId: String(message.chat.id),
    telegramUserId: String(sender.id),
    lang: sender.language_code ?? "pt-BR",
    messageId: message.message_id!,
    text:
      !callback && typeof message.text === "string"
        ? message.text.trim()
        : undefined,
    callback: callback ? { id: callback.id, data: callback.data } : undefined,
  }

  if (callback) return event
  const photo = largestPhoto(message.photo)
  if (photo) {
    event.attachment = {
      fileId: photo.file_id,
      mimeType: "image/jpeg",
      fileSize: photo.file_size,
      messageId: event.messageId,
    }
  } else if (typeof message.document?.file_id === "string") {
    event.attachment = {
      fileId: message.document.file_id,
      mimeType: message.document.mime_type ?? "application/octet-stream",
      fileSize: message.document.file_size,
      messageId: event.messageId,
    }
  }
  return event
}
