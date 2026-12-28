import type { ManageMcpExpenseOperation } from "@/Financial/applications/financeRecord/ManageMcpExpenseOperation"
import { interactionCopy } from "./McpInteractionCopy"
import { financialConfirmationPage } from "./McpIncomeConfirmationPage"

const copies = {
  "pt-BR": {
    title: "Confirmar despesa já paga",
    login: "Entre na sua conta para revisar a preparação.",
    pending:
      "Este é apenas um rascunho. Nenhum lançamento ou saldo foi alterado. Confirme somente se a despesa já foi paga. O acesso e os dados serão verificados novamente.",
    confirmed: "Despesa registrada.",
    cancelled: "Rascunho cancelado. Nenhum lançamento foi registrado.",
    expired: "Rascunho expirado. Nenhum lançamento foi registrado.",
    account: "Conta de disponibilidade",
    concept: "Conceito de despesa",
    costCenter: "Centro de custos",
    accountType: "Tipo de conta",
    amount: "Valor e moeda",
    date: "Data do pagamento (UTC)",
    description: "Descrição",
    expires: "Validade (UTC)",
    receipt: "Comprovante do registro",
    confirm: "Confirmar despesa",
    cancel: "Cancelar rascunho",
    reload: "Atualizar estado",
    denied:
      "A confirmação não está autorizada. Atualize a página para verificar o estado.",
    rejected:
      "Não foi possível registrar com os dados atuais. Atualize a página para verificar o estado.",
    unknown:
      "Não foi possível confirmar o resultado. Atualize a página para verificar o estado antes de tentar novamente.",
  },
  es: {
    title: "Confirmar gasto ya pagado",
    login: "Ingresa a tu cuenta para revisar la preparación.",
    pending:
      "Este es solo un borrador. No se ha registrado ningún movimiento ni modificado saldos. Confirma únicamente si el gasto ya fue pagado. Volveremos a verificar el acceso y los datos.",
    confirmed: "Gasto registrado.",
    cancelled: "Borrador cancelado. No se registró ningún movimiento.",
    expired: "Borrador vencido. No se registró ningún movimiento.",
    account: "Cuenta de disponibilidad",
    concept: "Concepto de gasto",
    costCenter: "Centro de costo",
    accountType: "Tipo de cuenta",
    amount: "Importe y moneda",
    date: "Fecha de pago (UTC)",
    description: "Descripción",
    expires: "Vencimiento (UTC)",
    receipt: "Comprobante del registro",
    confirm: "Confirmar gasto",
    cancel: "Cancelar borrador",
    reload: "Actualizar estado",
    denied:
      "La confirmación no está autorizada. Actualiza la página para verificar el estado.",
    rejected:
      "No fue posible registrar con los datos actuales. Actualiza la página para verificar el estado.",
    unknown:
      "No fue posible confirmar el resultado. Actualiza la página para comprobar el estado antes de intentar nuevamente.",
  },
  en: {
    title: "Confirm already-paid expense",
    login: "Sign in to your account to review the preparation.",
    pending:
      "This is only a draft. No financial record or balance has changed. Confirm only if the expense has already been paid. Access and details will be checked again.",
    confirmed: "Expense recorded.",
    cancelled: "Draft cancelled. No financial record was created.",
    expired: "Draft expired. No financial record was created.",
    account: "Availability account",
    concept: "Expense concept",
    costCenter: "Cost center",
    accountType: "Account type",
    amount: "Amount and currency",
    date: "Date paid (UTC)",
    description: "Description",
    expires: "Expires (UTC)",
    receipt: "Registration receipt",
    confirm: "Confirm expense",
    cancel: "Cancel draft",
    reload: "Refresh status",
    denied:
      "Confirmation is not authorized. Refresh the page to check the status.",
    rejected:
      "The expense could not be recorded with the current details. Refresh the page to check the status.",
    unknown:
      "The outcome could not be confirmed. Refresh the page to check the status before trying again.",
  },
} as const

export function expenseConfirmationPage(
  preview: Awaited<ReturnType<ManageMcpExpenseOperation["preview"]>> | null,
  acceptLanguage: string | null,
  pagePath: string,
  loginPath: string,
  operationId: string
): Response {
  const text = copies[interactionCopy(acceptLanguage).language]
  return financialConfirmationPage(
    preview,
    acceptLanguage,
    pagePath,
    loginPath,
    operationId,
    text,
    preview
      ? [
          [text.costCenter, preview.costCenterName],
          [text.accountType, preview.accountType],
        ]
      : [],
    "expense-state"
  )
}
