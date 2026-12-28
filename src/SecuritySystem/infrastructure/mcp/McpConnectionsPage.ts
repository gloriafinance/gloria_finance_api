import type { McpConnectionsPreview } from "../oauth/McpOAuthProvider"
import { interactionCopy } from "./McpInteractionCopy"
import { escapeHtml, interactionDocument } from "./McpInteractionPage"

const copies = {
  "pt-BR": {
    title: "Conexões com aplicativos",
    login: "Entre para consultar ou desconectar aplicativos autorizados.",
    intro:
      "Você pode desconectar as autorizações da sua conta. Seus acessos atuais ainda dependem das permissões da igreja.",
    current: "Conexões da sua igreja atual",
    previous: "Conexões de vínculos anteriores",
    inactive:
      "Seu vínculo atual não permite consultas. Você ainda pode desconectar suas próprias autorizações.",
    oldNote:
      "Estas conexões não mostram dados de outros vínculos. Você pode desconectá-las.",
    unavailable: "Aplicativo indisponível",
    available: "Aplicativo registrado e disponível",
    unknown: "Aplicativo sem nome disponível",
    granted: "Autorizado em",
    disconnect: "Desconectar",
    confirm:
      "Desconectar esta autorização? O acesso concedido será revogado definitivamente. Outras conexões não serão afetadas.",
    empty: "Nenhuma conexão nesta página.",
    next: "Próxima página",
    first: "Primeira página",
    scopesUnavailable: "Permissões armazenadas indisponíveis para exibição.",
    failed:
      "Não foi possível confirmar a operação. Recarregue a página para verificar o estado.",
  },
  es: {
    title: "Conexiones con aplicaciones",
    login: "Ingresa para consultar o desconectar aplicaciones autorizadas.",
    intro:
      "Puedes desconectar las autorizaciones de tu cuenta. El acceso actual también depende de tus permisos en la iglesia.",
    current: "Conexiones de tu iglesia actual",
    previous: "Conexiones de asignaciones anteriores",
    inactive:
      "Tu asignación actual no permite consultas. Aún puedes desconectar tus propias autorizaciones.",
    oldNote:
      "Estas conexiones no muestran datos de otras asignaciones. Puedes desconectarlas.",
    unavailable: "Aplicación no disponible",
    available: "Aplicación registrada y disponible",
    unknown: "Aplicación sin nombre disponible",
    granted: "Autorizada el",
    disconnect: "Desconectar",
    confirm:
      "¿Desconectar esta autorización? Se revocará definitivamente el acceso concedido. No afectará otras conexiones.",
    empty: "No hay conexiones en esta página.",
    next: "Página siguiente",
    first: "Primera página",
    scopesUnavailable: "Permisos guardados no disponibles para mostrar.",
    failed:
      "No se pudo confirmar la operación. Recarga la página para comprobar el estado.",
  },
  en: {
    title: "App connections",
    login: "Sign in to view or disconnect authorized apps.",
    intro:
      "You can disconnect the authorizations on your account. Current access still depends on your church permissions.",
    current: "Connections for your current church",
    previous: "Connections from previous assignments",
    inactive:
      "Your current assignment does not allow queries. You can still disconnect your own authorizations.",
    oldNote:
      "These connections do not show data from other assignments. You can disconnect them.",
    unavailable: "App unavailable",
    available: "Registered app available",
    unknown: "App name unavailable",
    granted: "Authorized on",
    disconnect: "Disconnect",
    confirm:
      "Disconnect this authorization? The granted access will be permanently revoked. Other connections will not be affected.",
    empty: "No connections on this page.",
    next: "Next page",
    first: "First page",
    scopesUnavailable: "Stored permissions unavailable for display.",
    failed:
      "The operation could not be confirmed. Reload the page to check its status.",
  },
} as const

const script = `
(() => {
  const status = document.getElementById("message");
  const show = text => { status.textContent = text; status.focus(); };
  const forms = [...document.querySelectorAll("form[data-operation]")];
  let busy = false;
  const sync = () => { for (const form of forms) form.querySelector("button").disabled = busy; };
  for (const form of forms) form.addEventListener("submit", async event => {
    event.preventDefault();
    if (busy) return;
    const login = form.dataset.operation === "login";
    if (!login && !window.confirm(form.dataset.confirm)) return;
    const body = login ? { email: form.elements.namedItem("email").value, password: form.elements.namedItem("password").value }
      : { grantId: form.dataset.grantId, confirm: true };
    if (login) form.elements.namedItem("password").value = "";
    busy = true; sync(); show(form.dataset.working);
    try {
      const response = await fetch(form.dataset.endpoint, {
        method: "POST", credentials: "same-origin", redirect: "error", cache: "no-store",
        headers: { "Content-Type": "application/json", "Accept": "application/json" }, body: JSON.stringify(body),
      });
      if (response.status === 204) {
        if (login) window.location.assign(form.dataset.page);
        else window.location.reload();
        return;
      }
      if (login && response.status === 401) {
        busy = false; sync(); show(form.dataset.invalidCredentials); return;
      }
      throw new Error();
    } catch { show(form.dataset.failed); }
    finally { if (login) body.password = ""; }
  });
  sync();
})();
`

export function connectionsPage(
  preview: McpConnectionsPreview,
  acceptLanguage: string | null,
  path: string,
  after: string | null
): Response {
  const { language, copy } = interactionCopy(acceptLanguage)
  const text = copies[language]
  const escape = escapeHtml
  const common = `data-working="${escape(copy.working)}" data-failed="${escape(text.failed)}"`
  const status =
    '<p id="message" role="status" aria-live="polite" tabindex="-1"></p>'
  let contents: string
  if (preview.kind === "login") {
    contents = `<h1>${escape(text.title)}</h1><p>${escape(text.login)}</p>
      <form id="connection-login" method="post" data-operation="login" data-endpoint="${escape(path + "/login")}" data-page="${escape(path)}" data-invalid-credentials="${escape(copy.invalidCredentials)}" ${common}>
      <div class="field"><label for="email">${escape(copy.email)}</label><input id="email" name="email" type="email" autocomplete="username" required></div>
      <div class="field"><label for="password">${escape(copy.password)}</label><input id="password" name="password" type="password" autocomplete="current-password" required></div>
      <button id="primary" type="submit" class="primary" disabled>${escape(copy.signIn)}</button></form>`
  } else {
    const formatter = new Intl.DateTimeFormat(language, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "UTC",
    })
    const cards = (current: boolean) =>
      preview.connections
        .filter((connection) => connection.currentChurch === current)
        .map((connection) => {
          const scopes =
            connection.scopes.length > 0 &&
            connection.scopes.every((scope) =>
              Object.hasOwn(copy.scopes, scope)
            ) &&
            new Set(connection.scopes).size === connection.scopes.length
              ? connection.scopes
                  .map((scope) => escape(copy.scopes[scope]!.label))
                  .join(", ")
              : escape(text.scopesUnavailable)
          return `<dl><dt>${escape(text.granted)}</dt><dd><time datetime="${escape(connection.grantedAt)}">${escape(formatter.format(new Date(connection.grantedAt)))} UTC</time></dd>
        <dt>${escape(copy.client)}</dt><dd>${escape(connection.clientName ?? text.unknown)}</dd>
        <dd class="muted">${escape(connection.available ? text.available : text.unavailable)}</dd>
        ${current ? `<dt>${escape(copy.permissions)}</dt><dd>${scopes}</dd>` : ""}
        <dd><form method="post" data-operation="disconnect" data-endpoint="${escape(path + "/disconnect")}" data-grant-id="${escape(connection.grantId)}" data-confirm="${escape(text.confirm)}" ${common}><button type="submit" class="secondary" disabled>${escape(text.disconnect)}</button></form></dd></dl>`
        })
        .join("")
    const current = cards(true),
      previous = cards(false)
    const next =
      preview.nextCursor === null
        ? ""
        : `<a id="next" href="${escape(path + "?after=" + preview.nextCursor)}">${escape(text.next)}</a>`
    const first =
      after === null
        ? ""
        : `<a id="first" href="${escape(path)}">${escape(text.first)}</a>`
    contents = `<h1>${escape(text.title)}</h1><p>${escape(preview.identityActive ? text.intro : text.inactive)}</p>
      ${current ? `<section id="current-connections"><h2>${escape(text.current)}</h2>${current}</section>` : ""}
      ${previous ? `<section id="previous-connections"><h2>${escape(text.previous)}</h2><p class="muted">${escape(text.oldNote)}</p>${previous}</section>` : ""}
      ${!preview.connections.length ? `<p>${escape(text.empty)}</p>` : ""}
      <nav class="actions">${first}${next}</nav>`
  }
  return interactionDocument(
    acceptLanguage,
    text.title,
    contents + status + `<noscript><p>${escape(copy.noScript)}</p></noscript>`,
    200,
    script
  )
}
