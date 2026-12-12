import { Controller, Get, Res, type ServerResponse } from "bun-platform-kit"

import { openApiDocument } from "../openapi/OpenApiDocument.generated"

@Controller("/docs")
export class ApiDocsController {
  @Get("/openapi.json")
  async spec(@Res() res: ServerResponse): Promise<void> {
    await res
      .set("Content-Type", "application/json; charset=utf-8")
      .status(200)
      .json(openApiDocument)
  }

  @Get("/")
  async docs(@Res() res: ServerResponse): Promise<void> {
    const html = `<!DOCTYPE html>
<html lang="pt-BR">
  <head>
    <title>Glória Finance API Reference</title>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <link
      rel="icon"
      href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%230f172a'/%3E%3Cpath d='M32 12v40M20 24h24' stroke='%23f8fafc' stroke-width='7' stroke-linecap='round'/%3E%3C/svg%3E"
    />
    <style>
      :root { color-scheme: dark; font-family: Inter, ui-sans-serif, system-ui, sans-serif; }
      * { box-sizing: border-box; }
      body { margin: 0; background: #0f172a; color: #e2e8f0; }
      header { border-bottom: 1px solid #334155; padding: 32px clamp(20px, 5vw, 72px); }
      h1 { margin: 0 0 8px; font-size: clamp(24px, 4vw, 38px); }
      header p { margin: 0; color: #94a3b8; }
      main { max-width: 1200px; margin: 0 auto; padding: 28px clamp(20px, 5vw, 72px) 64px; }
      #search { width: 100%; margin-bottom: 24px; padding: 12px 14px; border: 1px solid #475569; border-radius: 8px; background: #1e293b; color: #f8fafc; font-size: 16px; }
      .operation { margin: 14px 0; overflow: hidden; border: 1px solid #334155; border-radius: 10px; background: #1e293b; }
      summary { display: flex; gap: 12px; align-items: center; cursor: pointer; padding: 16px; list-style: none; }
      summary::-webkit-details-marker { display: none; }
      .method { min-width: 72px; padding: 4px 8px; border-radius: 5px; color: #082f49; font-size: 12px; font-weight: 800; text-align: center; }
      .get { background: #67e8f9; } .post { background: #86efac; } .put, .patch { background: #fde68a; } .delete { background: #fca5a5; }
      .path { font-family: ui-monospace, SFMono-Regular, monospace; font-weight: 650; }
      .summary-text { margin-left: auto; color: #94a3b8; text-align: right; }
      .details { border-top: 1px solid #334155; padding: 18px; }
      .details h3 { margin: 20px 0 8px; font-size: 14px; color: #cbd5e1; }
      .details h3:first-child { margin-top: 0; }
      .details p { color: #cbd5e1; }
      table { width: 100%; border-collapse: collapse; font-size: 14px; }
      th, td { padding: 9px; border-bottom: 1px solid #334155; text-align: left; vertical-align: top; }
      th { color: #94a3b8; font-weight: 600; }
      code, pre { font-family: ui-monospace, SFMono-Regular, monospace; }
      pre { overflow: auto; margin: 8px 0 0; padding: 12px; border-radius: 6px; background: #0f172a; color: #cbd5e1; }
      .empty, .error { padding: 24px; border: 1px solid #334155; border-radius: 10px; color: #fda4af; }
      @media (max-width: 700px) { summary { flex-wrap: wrap; } .summary-text { width: 100%; margin-left: 0; text-align: left; } }
    </style>
  </head>
  <body>
    <header>
      <h1>Glória Finance API Reference</h1>
      <p>OpenAPI ${openApiDocument.info.version} · documentação servida pela própria API</p>
    </header>
    <main>
      <input id="search" type="search" placeholder="Filtrar por rota, método ou descrição..." />
      <section id="operations"><p class="empty">Carregando operações...</p></section>
    </main>
    <script>
      const escapeHtml = (value) => String(value ?? "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#039;");

      const codeBlock = (value) => value
        ? \`<pre>\${escapeHtml(JSON.stringify(value, null, 2))}</pre>\`
        : "";

      const renderOperation = (path, method, operation) => {
        const parameters = operation.parameters ?? [];
        const responses = Object.entries(operation.responses ?? {}).map(([status, response]) =>
          \`<tr><td><code>\${escapeHtml(status)}</code></td><td>\${escapeHtml(response.description)}</td></tr>\`
        ).join("");
        const parameterRows = parameters.map((parameter) =>
          \`<tr><td><code>\${escapeHtml(parameter.name)}</code></td><td>\${escapeHtml(parameter.in)}</td><td>\${parameter.required ? "sim" : "não"}</td><td>\${escapeHtml(parameter.description)}</td></tr>\`
        ).join("");
        const requestBody = operation.requestBody?.content ?? {};
        const requestExamples = Object.entries(requestBody).map(([contentType, content]) =>
          \`<h3>\${escapeHtml(contentType)}</h3>\${codeBlock(content.example ?? content.schema)}\`
        ).join("");
        const text = [path, method, operation.summary, operation.description, operation.operationId].filter(Boolean).join(" ").toLowerCase();

        return \`<details class="operation" data-search="\${escapeHtml(text)}">
          <summary><span class="method \${method}">\${escapeHtml(method.toUpperCase())}</span><span class="path">\${escapeHtml(path)}</span><span class="summary-text">\${escapeHtml(operation.summary)}</span></summary>
          <div class="details">
            \${operation.description ? \`<p>\${escapeHtml(operation.description)}</p>\` : ""}
            \${parameterRows ? \`<h3>Parâmetros</h3><table><thead><tr><th>Nome</th><th>Local</th><th>Obrigatório</th><th>Descrição</th></tr></thead><tbody>\${parameterRows}</tbody></table>\` : ""}
            \${requestExamples ? \`<h3>Corpo da requisição</h3>\${requestExamples}\` : ""}
            \${responses ? \`<h3>Respostas</h3><table><thead><tr><th>Status</th><th>Descrição</th></tr></thead><tbody>\${responses}</tbody></table>\` : ""}
          </div>
        </details>\`;
      };

      const render = (spec) => {
        const operations = Object.entries(spec.paths ?? {}).flatMap(([path, pathItem]) =>
          Object.entries(pathItem).filter(([method]) => ["get", "post", "put", "patch", "delete", "options", "head"].includes(method))
            .map(([method, operation]) => renderOperation(path, method, operation))
        ).join("");
        const container = document.querySelector("#operations");
        container.innerHTML = operations || '<p class="empty">Nenhuma operação documentada.</p>';
        document.querySelector("#search").addEventListener("input", (event) => {
          const query = event.target.value.toLowerCase().trim();
          document.querySelectorAll(".operation").forEach((item) => {
            item.hidden = query !== "" && !item.dataset.search.includes(query);
          });
        });
      };

      fetch("/docs/openapi.json")
        .then((response) => { if (!response.ok) throw new Error("Não foi possível carregar o OpenAPI"); return response.json(); })
        .then(render)
        .catch((error) => { document.querySelector("#operations").innerHTML = \`<p class="error">\${escapeHtml(error.message)}</p>\`; });
    </script>
  </body>
</html>`

    await res
      .set("Content-Type", "text/html; charset=utf-8")
      .status(200)
      .send(html)
  }
}
