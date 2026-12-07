export const TELEGRAM_LINK_TOKEN_TTL_SECONDS = 300

export type TelegramLinkTokenPayload = {
  token: string
  churchId: string
  userId: string
  lang: string
}

export function buildTelegramLinkCacheKey(token: string): string {
  return `telegram:link:${token}`
}
