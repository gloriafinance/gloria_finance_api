import { normalizeTelegramLinkReplyLocale } from "./TelegramLinkReply.localization"
import type { TelegramStep } from "../types/TelegramFlow.type"

const catalogs = {
  "pt-BR": {
    welcome: "Selecione a operação desejada.",
    help: "Selecione uma operação no menu. Envie os comprovantes e pressione Finalizar.",
    forbidden: "Você não tem permissão para realizar esta operação.",
    cancelled: "Operação cancelada.",
    expired: "Esta opção expirou. Selecione uma operação no menu.",
    empty: "Não há opções ativas disponíveis para esta etapa.",
    cost: "Selecione o centro de custo:",
    account: "Selecione a conta de disponibilidade:",
    concept: "Selecione o conceito financeiro:",
    files:
      "Envie as fotos ou PDFs do comprovante (até 5 arquivos de 5 MB). Aguarde a confirmação de cada envio antes de finalizar.",
    count: "Arquivos recebidos:",
    invalid:
      "Arquivo não aceito ou já recebido. Envie JPEG, PNG ou PDF, até 5 MB por arquivo.",
    finish: "✅ Finalizar",
    cancel: "❌ Cancelar",
    previous: "‹ Anterior",
    next: "Próximo ›",
    queued:
      "Solicitação enviada para processamento. Nenhum lançamento foi registrado ainda.",
    failed:
      "Não foi possível preparar a operação após novas tentativas. Nenhum lançamento foi registrado. Entre em contato com o suporte.",
    generated:
      "Dados preparados pelo Glória Assistance. Nenhum lançamento foi registrado ainda.",
    rejected:
      "Não foi possível preparar a operação: a autorização ou os dados selecionados não estão mais disponíveis.",
  },
  es: {
    welcome: "Selecciona la operación deseada.",
    help: "Selecciona una operación en el menú. Envía los comprobantes y presiona Finalizar.",
    forbidden: "No tienes permiso para realizar esta operación.",
    cancelled: "Operación cancelada.",
    expired: "Esta opción expiró. Selecciona una operación en el menú.",
    empty: "No hay opciones activas disponibles para este paso.",
    cost: "Selecciona el centro de costo:",
    account: "Selecciona la cuenta de disponibilidad:",
    concept: "Selecciona el concepto financiero:",
    files:
      "Envía fotos o PDF del comprobante (hasta 5 archivos de 5 MB). Espera la confirmación de cada envío antes de finalizar.",
    count: "Archivos recibidos:",
    invalid:
      "Archivo no admitido o ya recibido. Envía JPEG, PNG o PDF, hasta 5 MB por archivo.",
    finish: "✅ Finalizar",
    cancel: "❌ Cancelar",
    previous: "‹ Anterior",
    next: "Siguiente ›",
    queued:
      "Solicitud enviada para procesamiento. Todavía no se ha registrado ningún movimiento.",
    failed:
      "No se pudo preparar la operación después de varios intentos. No se registró ningún movimiento. Contacta con soporte.",
    generated:
      "Glória Assistance preparó los datos. Todavía no se ha registrado ningún movimiento.",
    rejected:
      "No se pudo preparar la operación: el permiso o los datos seleccionados ya no están disponibles.",
  },
  en: {
    welcome: "Select an operation.",
    help: "Select an operation from the menu. Send receipts and press Finish.",
    forbidden: "You are not authorized to perform this operation.",
    cancelled: "Operation cancelled.",
    expired: "This option expired. Select an operation from the menu.",
    empty: "No active options are available for this step.",
    cost: "Select the cost center:",
    account: "Select the availability account:",
    concept: "Select the financial concept:",
    files:
      "Send receipt photos or PDFs (up to 5 files, 5 MB each). Wait for each upload acknowledgement before finishing.",
    count: "Files received:",
    invalid:
      "Unsupported or duplicate file. Send JPEG, PNG or PDF, up to 5 MB each.",
    finish: "✅ Finish",
    cancel: "❌ Cancel",
    previous: "‹ Previous",
    next: "Next ›",
    queued:
      "Request queued for processing. No financial entry has been recorded yet.",
    failed:
      "The operation could not be prepared after retries. No financial entry was recorded. Contact support.",
    generated:
      "Glória Assistance prepared the data. No financial entry has been recorded yet.",
    rejected:
      "The operation could not be prepared: authorization or selected data is no longer available.",
  },
}
export const telegramFlowText = (lang: string) =>
  catalogs[normalizeTelegramLinkReplyLocale(lang)]
export function stepPrompt(step: TelegramStep, lang: string): string {
  const text = telegramFlowText(lang)
  return {
    COST_CENTER: text.cost,
    AVAILABILITY_ACCOUNT: text.account,
    FINANCIAL_CONCEPT: text.concept,
    ATTACHMENTS: text.files,
  }[step]
}
