import type { LinkTelegramAccountStatus } from "../LinkTelegramAccount"
import {
  TELEGRAM_AVAILABLE_ACTIONS,
  type TelegramAction,
} from "../types/TelegramFlow.type"

export type TelegramLinkReplyLocale = "pt-BR" | "es" | "en"

export type TelegramLinkReplyCatalog = {
  status: Record<LinkTelegramAccountStatus, string>
  missingToken: string
}

export type TelegramCatalogOptions = {
  options: { action: TelegramAction | "HELP"; text: string }[]
}

const CATALOGS_OPTS: Record<TelegramLinkReplyLocale, TelegramCatalogOptions> = {
  "pt-BR": {
    options: [
      { action: "INCOME", text: "💰 Registrar receita" },
      { action: "EXPENSE", text: "💸 Registrar despesa" },
      { action: "PURCHASE", text: "🛒 Registrar uma compra" },
      { action: "HELP", text: "❓ Ajuda" },
    ],
  },
  es: {
    options: [
      { action: "INCOME", text: "💰 Registrar ingreso" },
      { action: "EXPENSE", text: "💸 Registrar gasto" },
      { action: "PURCHASE", text: "🛒 Registrar una compra" },
      { action: "HELP", text: "❓ Ayuda" },
    ],
  },
  en: {
    options: [
      { action: "INCOME", text: "💰 Register income" },
      { action: "EXPENSE", text: "💸 Register expense" },
      { action: "PURCHASE", text: "🛒 Register purchase" },
      { action: "HELP", text: "❓ Help" },
    ],
  },
}

const LEGACY_MENU_OPTIONS: TelegramCatalogOptions["options"] = [
  { action: "PURCHASE", text: "🛒Registrar uma compra" },
  { action: "PURCHASE", text: "🛒Registrar una compra" },
  { action: "PURCHASE", text: "🛒Register purchase" },
  { action: "HELP", text: "❔ Ajuda" },
  { action: "HELP", text: "❔ Ayuda" },
  { action: "HELP", text: "❔ Help" },
]

const CATALOGS: Record<TelegramLinkReplyLocale, TelegramLinkReplyCatalog> = {
  "pt-BR": {
    status: {
      OPTION_NOT_RECOGNIZED:
        "Opção não reconhecida. Por favor, selecione uma opção válida.",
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
      OPTION_NOT_RECOGNIZED:
        "Opción no reconocida. Por favor, seleccione una opción válida.",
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
  en: {
    status: {
      OPTION_NOT_RECOGNIZED:
        "Option not recognized. Please select a valid option.",
      LINKED:
        "✅ Account linked successfully to Glória Finance! Your user is now connected to the chatbot.",
      INVALID_OR_EXPIRED_TOKEN:
        "⚠️ This link is invalid or has expired (valid for 5 minutes). Generate a new link in the Glória Finance settings.",
      USER_ALREADY_CONNECTED:
        "ℹ️ This Glória Finance user is already connected to Telegram and does not allow reconnection.",
      TELEGRAM_ALREADY_LINKED:
        "⚠️ This Telegram account is already linked to another Glória Finance user.",
    },
    missingToken:
      "ℹ️ To connect your account, go to Settings in Glória Finance and click on Connect Telegram to generate your link.",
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

  if (normalized.startsWith("en")) return "en"
  return DEFAULT_TELEGRAM_LINK_REPLY_LOCALE
}

export const getTelegramReplyCatalog = (
  value?: string
): TelegramLinkReplyCatalog => {
  return CATALOGS[normalizeTelegramLinkReplyLocale(value)]
}

export const getTelegramMainMenuOptions = (
  value?: string
): TelegramCatalogOptions => {
  return {
    options: CATALOGS_OPTS[
      normalizeTelegramLinkReplyLocale(value)
    ].options.filter(
      ({ action }) =>
        action === "HELP" || TELEGRAM_AVAILABLE_ACTIONS.includes(action)
    ),
  }
}

/** The link locale and the Telegram client's locale may differ. */
export function resolveTelegramMenuAction(
  text: string,
  lang: string
): TelegramAction | "HELP" | undefined {
  const primary = CATALOGS_OPTS[
    normalizeTelegramLinkReplyLocale(lang)
  ].options.find((option) => option.text === text)
  if (primary) return primary.action
  for (const locale of ["pt-BR", "es", "en"] as const) {
    const option = CATALOGS_OPTS[locale].options.find(
      (item) => item.text === text
    )
    if (option) return option.action
  }
  const legacy = LEGACY_MENU_OPTIONS.find((option) => option.text === text)
  if (legacy) return legacy.action
  return undefined
}
