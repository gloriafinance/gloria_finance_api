import type { TelegramSession } from "../types/TelegramFlow.type"

export type TelegramLogContext = {
  sessionId: string
  churchId: string
  userId: string
  chatId: string
  action: string
  lang: string
  country: string
  requestId?: string
  jobId?: string
  correlationId?: string
  assistanceRequestId?: string
  attempt?: number
  maxAttempts?: number
}

export function telegramLogContext(
  session: TelegramSession &
    Partial<{
      requestId: string
      jobId: string
      correlationId: string
      assistanceRequestId: string
      attempt: number
      maxAttempts: number
    }>
): TelegramLogContext {
  return {
    sessionId: session.sessionId,
    churchId: session.churchId,
    userId: session.userId,
    chatId: session.chatId,
    action: session.action,
    lang: session.lang,
    country: session.country,
    ...(session.requestId ? { requestId: session.requestId } : {}),
    ...(session.jobId ? { jobId: session.jobId } : {}),
    ...(session.correlationId ? { correlationId: session.correlationId } : {}),
    ...(session.assistanceRequestId
      ? { assistanceRequestId: session.assistanceRequestId }
      : {}),
    ...(session.attempt !== undefined ? { attempt: session.attempt } : {}),
    ...(session.maxAttempts !== undefined
      ? { maxAttempts: session.maxAttempts }
      : {}),
  }
}

export function logErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "unknown"
}
