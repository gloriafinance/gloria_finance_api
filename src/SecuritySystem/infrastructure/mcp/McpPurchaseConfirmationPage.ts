import type { McpPurchasePreparation } from "./McpPurchasePreparation"
import { McpPurchaseOperationStatus } from "../../domain/McpPurchaseOperation"
import { interactionCopy } from "./McpInteractionCopy"
import { escapeHtml, interactionDocument } from "./McpInteractionPage"

const copies = {
  "pt-BR": {
    title: "Confirmar compra já paga",
    login: "Entre na sua conta para revisar a preparação.",
    pending:
      "Este é apenas um rascunho. Nenhum lançamento ou saldo foi alterado. Confirme somente se a compra já foi paga e anexe a fatura. O acesso e os dados serão verificados novamente.",
    confirming:
      "Confirmação iniciada. Retome para verificar o registro com o comprovante selecionado.",
    confirmed: "Compra registrada.",
    cancelled: "Rascunho cancelado. Nenhum lançamento foi registrado.",
    expired: "Rascunho expirado. Nenhum lançamento foi registrado.",
    tax: "Imposto",
    costCenter: "Centro de custo",
    invalidInvoice:
      "Selecione novamente uma fatura PDF, JPG, PNG ou WebP válida de até 10 MiB.",
    invoice: "Fatura original",
    account: "Conta de disponibilidade",
    concept: "Conceito de compra",
    amount: "Valor e moeda",
    date: "Data da compra (UTC)",
    description: "Descrição",
    expires: "Validade (UTC)",
    receipt: "Comprovante do registro",
    confirm: "Confirmar compra",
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
    title: "Confirmar compra ya pagada",
    login: "Ingresa a tu cuenta para revisar la preparación.",
    pending:
      "Este es solo un borrador. No se ha registrado ningún movimiento ni modificado saldos. Confirma únicamente si la compra ya fue pagada y adjunta la factura. Volveremos a verificar el acceso y los datos.",
    confirming:
      "Confirmación iniciada. Reanuda para verificar el registro con el comprobante seleccionado.",
    confirmed: "Compra registrada.",
    cancelled: "Borrador cancelado. No se registró ningún movimiento.",
    expired: "Borrador vencido. No se registró ningún movimiento.",
    tax: "Impuesto",
    costCenter: "Centro de costo",
    invalidInvoice:
      "Selecciona de nuevo una factura PDF, JPG, PNG o WebP válida de hasta 10 MiB.",
    invoice: "Factura original",
    account: "Cuenta de disponibilidad",
    concept: "Concepto de compra",
    amount: "Importe y moneda",
    date: "Fecha de compra (UTC)",
    description: "Descripción",
    expires: "Vencimiento (UTC)",
    receipt: "Comprobante del registro",
    confirm: "Confirmar compra",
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
    title: "Confirm already-paid purchase",
    login: "Sign in to your account to review the preparation.",
    pending:
      "This is only a draft. No financial record or balance has changed. Confirm only if the purchase is already paid and attach the original invoice. Access and details will be checked again.",
    confirming:
      "Confirmation started. Resume to verify the record with the selected invoice.",
    confirmed: "Purchase recorded.",
    cancelled: "Draft cancelled. No financial record was created.",
    expired: "Draft expired. No financial record was created.",
    tax: "Tax",
    costCenter: "Cost center",
    invalidInvoice:
      "Select a valid PDF, JPG, PNG or WebP invoice of up to 10 MiB again.",
    invoice: "Original invoice",
    account: "Availability account",
    concept: "Purchase concept",
    amount: "Amount and currency",
    date: "Purchase date (UTC)",
    description: "Description",
    expires: "Expires (UTC)",
    receipt: "Registration receipt",
    confirm: "Confirm purchase",
    cancel: "Cancel draft",
    reload: "Refresh status",
    denied:
      "Confirmation is not authorized. Refresh the page to check the status.",
    rejected:
      "The purchase could not be recorded with the current details. Refresh the page to check the status.",
    unknown:
      "The outcome could not be confirmed. Refresh the page to check the status before trying again.",
  },
} as const

// No URL supplied by the caller or interpolated JavaScript; both mutation
// endpoints and the identifier are escaped attributes from the server.
const script = `
(() => {
  const message = document.getElementById("message");
  const forms = [...document.querySelectorAll("form[data-operation]")];
  let busy = false;
  const show = text => { message.textContent = text; message.focus(); };
  const sync = () => { for (const form of forms) form.querySelector("button").disabled = busy; };
  for (const form of forms) form.addEventListener("submit", async event => {
    event.preventDefault();
    if (busy) return;
    const operation = form.dataset.operation;
    const login = operation === "login";
    const body = login
      ? { email: form.elements.namedItem("email").value, password: form.elements.namedItem("password").value }
      : { operationId: form.dataset.operationId, [operation]: true };
    if (login) form.elements.namedItem("password").value = "";
    busy = true; sync(); show(form.dataset.working);
    try {
      const invoice = operation === "confirm" ? form.elements.namedItem("invoice")?.files[0] : null;
      const attachment = invoice ? new FormData() : null;
      if (attachment) {
        attachment.append("file", invoice);
        attachment.append("operationId", form.dataset.operationId);
      }
      const response = await fetch(form.dataset.endpoint, {
        method: "POST", credentials: "same-origin", redirect: "error", cache: "no-store",
        headers: attachment ? { "Accept": "application/json" } : { "Content-Type": "application/json", "Accept": "application/json" }, body: attachment || JSON.stringify(body),
      });
      if ((login && response.status === 204) || (!login && response.status === 200)) {
        window.location.reload();
        return;
      }
      if (login && response.status === 401) {
        busy = false; sync(); show(form.dataset.invalidCredentials); return;
      }
      if (operation === "confirm" && [400, 413, 415].includes(response.status)) {
        if (form.elements.namedItem("invoice")) form.elements.namedItem("invoice").value = "";
        busy = false; sync(); show(form.dataset.invalidInvoice); return;
      }
      if (!login && response.status === 403) { show(form.dataset.denied); return; }
      if (!login && response.status === 409) { show(form.dataset.rejected); return; }
      throw new Error();
    } catch { show(form.dataset.unknown); }
    finally { if (login) body.password = ""; }
  });
  sync();
})();
`

export function purchaseConfirmationPage(
  preview: Awaited<ReturnType<McpPurchasePreparation["preview"]>> | null,
  acceptLanguage: string | null,
  pagePath: string,
  loginPath: string,
  operationId: string
): Response {
  const { language, copy } = interactionCopy(acceptLanguage)
  const text = copies[language]
  const escape = escapeHtml
  const common = `data-working="${escape(copy.working)}" data-unknown="${escape(text.unknown)}"`
  let body: string
  if (!preview) {
    body = `<p>${escape(text.login)}</p>
      <form method="post" data-operation="login" data-endpoint="${escape(loginPath)}" data-invalid-credentials="${escape(copy.invalidCredentials)}" ${common}>
        <div class="field"><label for="email">${escape(copy.email)}</label><input id="email" name="email" type="email" autocomplete="username" required></div>
        <div class="field"><label for="password">${escape(copy.password)}</label><input id="password" name="password" type="password" autocomplete="current-password" required></div>
        <button type="submit" class="primary" disabled>${escape(copy.signIn)}</button>
      </form>`
  } else {
    const statusText = {
      [McpPurchaseOperationStatus.PENDING]: text.pending,
      [McpPurchaseOperationStatus.CONFIRMING]: text.confirming,
      [McpPurchaseOperationStatus.CONFIRMED]: text.confirmed,
      [McpPurchaseOperationStatus.CANCELLED]: text.cancelled,
      [McpPurchaseOperationStatus.EXPIRED]: text.expired,
    }[preview.status]
    const row = (label: string, value: string) =>
      `<dt>${escape(label)}</dt><dd>${escape(value)}</dd>`
    body = `<p id="purchase-state">${escape(statusText)}</p><dl>
      ${row(text.account, preview.accountName + " (" + preview.accountType + ")")}
      ${row(text.concept, preview.financialConceptName)}
      ${row(text.amount, String(preview.total) + " " + preview.symbol)}
      ${row(text.date, preview.purchaseDate)}
      ${row(text.tax, String(preview.tax) + " " + preview.symbol)}
      ${row(text.costCenter, preview.costCenterName)}
      ${preview.items.map((item) => row(item.name, String(item.quantity) + " × " + String(item.price) + (item.total === undefined ? "" : " = " + String(item.total)))).join("")}
      ${preview.description === undefined ? "" : row(text.description, preview.description)}
      ${row(text.expires, preview.expiresAt)}
      ${preview.receipt === undefined ? "" : row(text.receipt, preview.receipt.purchaseId + " · " + preview.receipt.confirmedAt)}
      </dl>`
    if (
      preview.status === McpPurchaseOperationStatus.PENDING ||
      preview.status === McpPurchaseOperationStatus.CONFIRMING
    ) {
      const form = (
        operation: "confirm" | "cancel",
        label: string,
        css: string
      ) =>
        `<form method="post" data-operation="${operation}" data-operation-id="${escape(operationId)}" data-endpoint="${escape(pagePath + "/" + operation)}" ${common} data-denied="${escape(text.denied)}" data-rejected="${escape(text.rejected)}" data-invalid-invoice="${escape(text.invalidInvoice)}">${operation === "confirm" && preview.status === McpPurchaseOperationStatus.PENDING ? `<label for="invoice">${escape(text.invoice)}</label><input id="invoice" name="invoice" type="file" accept=".pdf,.jpg,.jpeg,.png,.webp" required>` : ""}<button type="submit" class="${css}" disabled>${escape(label)}</button></form>`
      body += `<div class="actions">${form("confirm", text.confirm, "primary")}${preview.status === McpPurchaseOperationStatus.PENDING ? form("cancel", text.cancel, "secondary") : ""}</div>`
    }
  }
  const page = pagePath + "?operationId=" + encodeURIComponent(operationId)
  return interactionDocument(
    acceptLanguage,
    text.title,
    `<h1>${escape(text.title)}</h1>${body}<p id="message" role="status" aria-live="polite" tabindex="-1"></p><a href="${escape(page)}">${escape(text.reload)}</a><noscript><p>${escape(copy.noScript)}</p></noscript>`,
    200,
    script
  )
}
