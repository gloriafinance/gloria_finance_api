import type { TelegramSession } from "../types/TelegramFlow.type"

export type TelegramLogContext = {
  sessionId: string
  churchId: string
  userId: string
  chatId: string
  action: string
  lang: string
  country: string
}

export function telegramLogContext(
  session: TelegramSession
): TelegramLogContext {
  return {
    sessionId: session.sessionId,
    churchId: session.churchId,
    userId: session.userId,
    chatId: session.chatId,
    action: session.action,
    lang: session.lang,
    country: session.country,
  }
}

export function logErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "unknown"
}
