import { MCP_AGENDA_CREATE_POLICY } from "./McpAgendaToolPolicy"
import { randomBytes } from "node:crypto"
import { readFileSync } from "node:fs"
import logoPath from "./gloria-finance-logo-horizontal.png" with { type: "file" }
import type { McpInteractionPreview } from "../oauth/McpOAuthProvider"
import { interactionCopy } from "./McpInteractionCopy"
import { MCP_EXPENSE_TOOL_POLICY } from "./McpExpenseToolPolicy"
import { MCP_EXPENSE_RECORD_TOOL_POLICY } from "./McpExpenseRecordToolPolicy"
import {
  MCP_PURCHASE_TOOL_POLICY,
  MCP_PURCHASE_RECORD_TOOL_POLICY,
} from "./McpPurchaseToolPolicy"
import {
  MCP_INCOME_TOOL_POLICY,
  MCP_INCOME_RECORD_TOOL_POLICY,
} from "./McpIncomeToolPolicy"

export const escapeHtml = (value: string): string =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character]!
  )

// Exact official frontend public/images/logoHorizontal.png, embedded by Bun.
const logo =
  "data:image/png;base64," + readFileSync(logoPath).toString("base64")

// Gloria Design System tokens (frontend docs/design-system.md).
const style = `
:root{color-scheme:light;--primary:#462371;--primary-dark:#321856;--canvas:#f4f5f9;--card:#fff;--text:#0f172a;--muted:#475569;--border:#cbd5e1;--danger:#e11d48}
@media(prefers-color-scheme:dark){:root{color-scheme:dark;--canvas:#0a0e17;--card:#0f172a;--text:#f1f5f9;--muted:#cbd5e1;--border:#475569;--danger:#fda4af}}
*{box-sizing:border-box}body{margin:0;background:var(--canvas);color:var(--text);font-family:Poppins,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;line-height:1.55}
main{max-width:38rem;margin:0 auto;padding:24px 16px;min-height:100vh;display:flex;flex-direction:column;justify-content:center}
header{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:16px}
.brand{width:17rem;max-width:100%;min-width:0;padding:8px 10px;background:#fff;border-radius:8px}.brand img{display:block;width:100%;height:auto}
.secure{color:var(--muted);font-size:.85rem}
article{padding:24px;background:var(--card);border:1px solid var(--border);border-radius:16px;box-shadow:0 1px 2px #0f172a18}
h1{font-size:1.45rem;line-height:1.3;margin:0 0 12px;font-weight:700}p{margin:0 0 16px}p,dd,small,label{overflow-wrap:anywhere}
.muted,small{color:var(--muted)}dl{margin:16px 0;padding:12px;border:1px solid var(--border);border-radius:12px}dt{font-size:.8rem;color:var(--muted);font-weight:600}dd{margin:0;font-weight:600}dd+dt{margin-top:8px}
.field{margin-bottom:16px}.field label,legend{display:block;font-weight:600;margin-bottom:6px}.field input{width:100%;padding:12px;border:1px solid var(--border);border-radius:12px;background:var(--card);color:var(--text);font:inherit}
fieldset{padding:0;margin:0 0 16px;border:0;min-width:0}label.option{display:flex;align-items:flex-start;gap:12px;border:1px solid var(--border);border-radius:12px;padding:12px;margin:8px 0;cursor:pointer}
.option input{accent-color:var(--primary);width:20px;height:20px;flex-shrink:0;margin:3px 0}
.option strong,.option small{display:block}.option small{font-size:.85rem;font-weight:400;margin-top:3px}
.option:has(input:checked){border-color:var(--primary)}.actions{display:flex;flex-wrap:wrap;gap:12px;margin-top:16px}
button{font:inherit;font-weight:600;border-radius:12px;padding:10px 16px;min-height:44px;flex:1;cursor:pointer}
button.primary{background:var(--primary);border:1px solid var(--primary);color:#fff}button.primary:hover:enabled{background:var(--primary-dark)}
button.secondary{background:var(--card);border:1px solid var(--border);color:var(--text)}button:disabled{opacity:.55;cursor:not-allowed}
:focus-visible{outline:3px solid #0284c7;outline-offset:3px}
#message{min-height:1.5em;margin:12px 0 0}#message.error{color:var(--danger)}#message:empty{display:none}
@media(max-width:400px){article{padding:16px}header{align-items:flex-start;flex-direction:column}}
`

// Static script only. The signed query stays in the browser URL and is sent
// unchanged to the existing POST endpoint; no dynamic script interpolation.
const script = `
(() => {
  const form = document.getElementById("interaction");
  if (!form) return;
  const message = document.getElementById("message");
  const primary = document.getElementById("primary");
  const deny = document.getElementById("deny");
  const boxes = [...form.querySelectorAll('input[name="scope"]')];
  const login = form.dataset.kind === "login";
  let busy = false;
  const selected = () => boxes.filter(box => box.checked);
  const hasPermission = () => selected().some(box => box.value !== "offline_access");
  const sync = () => {
    primary.disabled = busy || (!login && !hasPermission());
    if (deny) deny.disabled = busy;
    for (const box of boxes) box.disabled = busy;
  };
  const show = (text, error) => {
    message.textContent = text;
    message.classList.toggle("error", error);
    if (error) message.focus();
  };
  form.addEventListener("change", sync);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (busy) return;
    const oauth_query = window.location.search.slice(1);
    let body;
    if (login) {
      const email = form.elements.namedItem("email");
      const password = form.elements.namedItem("password");
      body = { email: email.value, password: password.value, oauth_query };
      password.value = "";
    } else {
      const accept = event.submitter === primary;
      if (!accept && event.submitter !== deny) return;
      if (accept && !hasPermission()) { show(form.dataset.choose, true); return; }
      body = { accept, scope: (accept ? selected() : boxes).map(box => box.value).join(" "), oauth_query };
    }
    busy = true;
    sync();
    show(form.dataset.working, false);
    try {
      const response = await fetch(form.dataset.endpoint, {
        method: "POST",
        credentials: "same-origin",
        redirect: "error",
        cache: "no-store",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify(body),
      });
      if (response.status !== 200) {
        if (login && response.status === 401) {
          busy = false; sync(); show(form.dataset.invalidCredentials, true); return;
        }
        throw new Error();
      }
      if (response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") throw new Error();
      const result = await response.json();
      if (!result || Array.isArray(result) || Object.keys(result).length !== 2 || result.redirect !== true || typeof result.url !== "string") throw new Error();
      const target = new URL(result.url);
      if (target.href !== result.url || target.hash || target.username || target.password) throw new Error();
      if (login && (target.origin !== location.origin || target.pathname !== form.dataset.consentPath || !target.search)) throw new Error();
      // Server validated this exact provider redirect/callback. Navigate,
      // never fetch/follow the callback to a different origin.
      window.location.assign(target.href);
    } catch {
      // No automatic retry of a possibly committed OAuth operation.
      show(form.dataset.restart, true);
    } finally {
      if (login) body.password = "";
    }
  });
  sync();
})();
`

export function interactionDocument(
  acceptLanguage: string | null,
  title: string,
  contents: string,
  status: number,
  clientScript: string | null
): Response {
  const { language, copy } = interactionCopy(acceptLanguage)
  const nonce = randomBytes(18).toString("base64url")
  const csp = [
    "default-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'none'",
    "img-src data:",
    `style-src 'nonce-${nonce}'`,
    ...(clientScript !== null
      ? [`script-src 'nonce-${nonce}'`, "connect-src 'self'"]
      : []),
  ].join("; ")
  return new Response(
    `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)} · Gloria Finance</title><style nonce="${nonce}">${style}</style></head><body><main><header><div class="brand"><img src="${logo}" alt="Gloria Finance" width="1840" height="340"></div><div class="secure">${escapeHtml(copy.secure)}</div></header><article>${contents}</article></main>${clientScript !== null ? `<script nonce="${nonce}">${clientScript}</script>` : ""}</body></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": csp,
        "Cache-Control": "no-store",
      },
    }
  )
}

export function interactionErrorPage(
  acceptLanguage: string | null,
  status: number
): Response {
  const { copy } = interactionCopy(acceptLanguage)
  return interactionDocument(
    acceptLanguage,
    copy.errorTitle,
    `<h1>${escapeHtml(copy.errorTitle)}</h1><p>${escapeHtml(copy.restart)}</p>`,
    status,
    null
  )
}

export function interactionPage(
  preview: McpInteractionPreview,
  acceptLanguage: string | null,
  issuerPath: string,
  consentPath: string
): Response {
  const { copy } = interactionCopy(acceptLanguage)
  const login = preview.kind === "login"
  const preparesIncome =
    preview.kind === "consent" &&
    preview.scopes.includes(MCP_INCOME_TOOL_POLICY.scope)
  const preparesExpense =
    preview.kind === "consent" &&
    preview.scopes.includes(MCP_EXPENSE_TOOL_POLICY.scope)
  const preparesPurchase =
    preview.kind === "consent" &&
    preview.scopes.includes(MCP_PURCHASE_TOOL_POLICY.scope)
  const recordsExpense =
    preview.kind === "consent" &&
    preview.scopes.includes(MCP_EXPENSE_RECORD_TOOL_POLICY.scope)
  const recordsIncome =
    preview.kind === "consent" &&
    preview.scopes.includes(MCP_INCOME_RECORD_TOOL_POLICY.scope)
  const recordsPurchase =
    preview.kind === "consent" &&
    preview.scopes.includes(MCP_PURCHASE_RECORD_TOOL_POLICY.scope)
  const createsAgenda =
    preview.kind === "consent" &&
    preview.scopes.includes(MCP_AGENDA_CREATE_POLICY.scope)
  const preparesBoth = preparesIncome && preparesExpense
  const title = login
    ? copy.loginTitle
    : recordsPurchase
      ? copy.purchaseRecordConsentTitle
      : recordsIncome && recordsExpense
        ? copy.combinedRecordConsentTitle
        : recordsIncome
          ? copy.incomeRecordConsentTitle
          : recordsExpense
            ? copy.expenseRecordConsentTitle
            : preparesPurchase
              ? copy.purchaseConsentTitle
              : preparesBoth
                ? copy.combinedConsentTitle
                : preparesExpense
                  ? copy.expenseConsentTitle
                  : preparesIncome
                    ? copy.incomeConsentTitle
                    : createsAgenda
                      ? copy.agendaConsentTitle
                      : copy.consentTitle
  const intro = login
    ? copy.loginIntro
    : recordsPurchase || recordsIncome || recordsExpense
      ? copy.expenseRecordIntro
      : preparesIncome || preparesExpense || preparesPurchase
        ? copy.incomeConsentIntro
        : createsAgenda
          ? copy.agendaConsentIntro
          : copy.consentIntro
  const choose =
    recordsPurchase ||
    recordsIncome ||
    recordsExpense ||
    preparesIncome ||
    preparesExpense ||
    preparesPurchase ||
    createsAgenda
      ? copy.incomeChoose
      : copy.choose
  const endpoint = issuerPath + (login ? "/gloria/login" : "/oauth2/consent")
  const details = `<dl><dt>${escapeHtml(copy.client)}</dt><dd>${escapeHtml(preview.clientName)}</dd>
    ${preview.kind === "consent" ? `<dt>${escapeHtml(copy.church)}</dt><dd>${escapeHtml(preview.churchName)}</dd>` : ""}</dl>`
  let fields: string
  if (preview.kind === "login") {
    fields = `<div class="field"><label for="email">${escapeHtml(copy.email)}</label><input id="email" name="email" type="email" autocomplete="username" required></div>
      <div class="field"><label for="password">${escapeHtml(copy.password)}</label><input id="password" name="password" type="password" autocomplete="current-password" required></div>
      <p class="muted">${escapeHtml(copy.loginNote)}</p>`
  } else {
    // Unknown scopes are not displayed as raw identifiers or silently omitted.
    if (preview.scopes.some((scope) => !Object.hasOwn(copy.scopes, scope)))
      return interactionErrorPage(acceptLanguage, 400)
    fields = `<fieldset><legend>${escapeHtml(copy.permissions)}</legend><p class="muted">${escapeHtml(choose)}</p>
      ${preview.scopes
        .map((scope) => {
          const text = copy.scopes[scope]!
          return `<label class="option"><input type="checkbox" name="scope" value="${escapeHtml(scope)}"><span><strong>${escapeHtml(text.label)}</strong><small>${escapeHtml(recordsPurchase && scope === MCP_PURCHASE_TOOL_POLICY.scope ? copy.purchasePrepareWithDelegationDetail : recordsExpense && scope === MCP_EXPENSE_TOOL_POLICY.scope ? copy.expensePrepareWithDelegationDetail : recordsIncome && scope === MCP_INCOME_TOOL_POLICY.scope ? copy.incomePrepareWithDelegationDetail : text.detail)}</small></span></label>`
        })
        .join(
          ""
        )}</fieldset><p class="muted">${escapeHtml(recordsPurchase ? copy.purchaseRecordNote : recordsIncome && recordsExpense ? copy.combinedRecordNote : recordsIncome ? copy.incomeRecordNote : recordsExpense ? copy.expenseRecordNote : preparesPurchase ? copy.purchaseNote : preparesBoth ? copy.combinedNote : preparesExpense ? copy.expenseNote : preparesIncome ? copy.incomeNote : createsAgenda ? "" : copy.readOnly)}</p>
      ${createsAgenda ? `<p class="muted">${escapeHtml(copy.agendaNote)}</p>` : ""}`
  }
  const content = `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(intro)}</p>${details}
    <form id="interaction" method="post" data-kind="${preview.kind}" data-endpoint="${escapeHtml(endpoint)}" data-consent-path="${escapeHtml(consentPath)}" data-working="${escapeHtml(copy.working)}" data-restart="${escapeHtml(copy.restart)}" data-invalid-credentials="${escapeHtml(copy.invalidCredentials)}" data-choose="${escapeHtml(choose)}">
      ${fields}<div class="actions">${login ? "" : `<button id="deny" type="submit" class="secondary" disabled>${escapeHtml(copy.deny)}</button>`}
      <button id="primary" type="submit" class="primary" disabled>${escapeHtml(login ? copy.signIn : copy.permit)}</button></div><p id="message" role="status" aria-live="polite" tabindex="-1"></p>
    </form><noscript><p>${escapeHtml(copy.noScript)}</p></noscript>`
  return interactionDocument(acceptLanguage, title, content, 200, script)
}
