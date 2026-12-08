import type { LinkTelegramAccountStatus } from "../LinkTelegramAccount.ts"

export type TelegramLinkReplyLocale = "pt-BR" | "es"

export type TelegramLinkReplyCatalog = {
  status: Record<LinkTelegramAccountStatus, string>
  missingToken: string
}

const CATALOGS: Record<TelegramLinkReplyLocale, TelegramLinkReplyCatalog> = {
  "pt-BR": {
    status: {
      LINKED:
        "✅ Conta vinculada com sucesso ao Glória Finance! Agora seu usuário está conectado ao chatbot.",
      INVALID_OR_EXPIRED_TOKEN:
        "⚠️ Este link de vinculação é inválido ou expirou (válido por 5 minutos). Gere um novo link nas configurações do Glória Finance.",
      USER_ALREADY_CONNECTED:
        "ℹ️ Este usuário do Glória Finance já está conectado ao Telegram e não permite reconexão.",
      TELEGRAM_ALREADY_LINKED:
        "⚠️ Esta conta do Telegram já está vinculada a outro usuário do Glória Finance.",
    },
    missingToken:
      "ℹ️ Para conectar sua conta, acesse Configurações no Glória Finance e clique em Conectar Telegram para gerar seu link de vinculação.",
  },
  es: {
    status: {
      LINKED:
        "✅ ¡Cuenta vinculada con éxito a Glória Finance! Ahora tu usuario está conectado al chatbot.",
      INVALID_OR_EXPIRED_TOKEN:
        "⚠️ Este enlace de vinculación es inválido o expiró (válido por 5 minutos). Genera un nuevo enlace en la configuración de Glória Finance.",
      USER_ALREADY_CONNECTED:
        "ℹ️ Este usuario de Glória Finance ya está conectado a Telegram y no permite reconexión.",
      TELEGRAM_ALREADY_LINKED:
        "⚠️ Esta cuenta de Telegram ya está vinculada a otro usuario de Glória Finance.",
    },
    missingToken:
      "ℹ️ Para conectar tu cuenta, accede a Configuración en Glória Finance y haz clic en Conectar Telegram para generar tu enlace de vinculación.",
  },
}

export const DEFAULT_TELEGRAM_LINK_REPLY_LOCALE: TelegramLinkReplyLocale =
  "pt-BR"

export const normalizeTelegramLinkReplyLocale = (
  value?: string
): TelegramLinkReplyLocale => {
  if (!value) {
    return DEFAULT_TELEGRAM_LINK_REPLY_LOCALE
  }

  const normalized = value.replace("_", "-").trim().toLowerCase()
  if (normalized.startsWith("es")) {
    return "es"
  }

  return DEFAULT_TELEGRAM_LINK_REPLY_LOCALE
}

export const getTelegramLinkReplyCatalog = (
  value?: string
): TelegramLinkReplyCatalog => {
  return CATALOGS[normalizeTelegramLinkReplyLocale(value)]
}
