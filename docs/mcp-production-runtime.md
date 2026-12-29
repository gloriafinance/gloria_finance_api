# MCP production runtime (dark activation)

The MCP runtime is mounted in the API only when `MCP_ENABLED=true`.
The default is disabled: no MCP OAuth provider, database initialization or
boundary is opened on behalf of MCP. Normal ERP bootstrap is unchanged.
Income, expense and purchase capabilities are independently disabled by default.
The MCP flags accept only the literal strings `true` and `false`.

## Required production configuration

Set these values in the existing restricted service secret/config mechanisms;
never commit them, put secrets in command-line arguments or log them:

- `MCP_ENABLED=false` until the activation gate passes.
- `MCP_PUBLIC_ORIGIN=https://mcp.gloriafinance.com.br`
- `MCP_OAUTH_SECRET` (generate a private random secret of at least 32 characters;
  persist the same value across restarts).
- `MCP_OPERATOR_USER_IDS` (comma-separated immutable IDs of existing,
  authorized ERP operators).
- `MCP_VERIFIER_CLIENT_ID`, `MCP_VERIFIER_CLIENT_SECRET` (from private registration).
- `MCP_BROWSER_ORIGINS` (optional exact HTTPS origins, comma-separated; empty
  initially).
- `MCP_INCOME_ENABLED=false` initially. When enabled, the runtime advertises
  `mcp:income:prepare`, `mcp:income:record` and optional `mcp:income:bank` independently. Existing grants
  require explicit consent for delegated recording or manual BANK income; bank recording requires all three relevant authorization scopes (prepare for draft, record for commit, bank for manual BANK). See
  [income preparation and recording](mcp-income-preparation.md).
- `MCP_EXPENSE_ENABLED=false` by default. When enabled, the runtime advertises
  `mcp:expense:prepare` and `mcp:expense:record` independently; existing grants
  do not gain the recording scope without explicit consent. See
  [delegated expense recording](mcp-expense-delegated-record.md).
- `MCP_PURCHASE_ENABLED=false` by default. When enabled, the runtime advertises
  `mcp:purchase:prepare` and `mcp:purchase:record` independently. Existing grants
  require separate consent for delegated recording with the original invoice.
- `MCP_AGENDA_ENABLED=false` by default. When enabled, exposes delegated
  `mcp:agenda:create` independently of public agenda reading. Requires explicit
  consent and current `schedule:configure`; only creates draft events.
  See [agenda event creation](mcp-agenda-event-creation.md).
- `MONGO_URI` (existing ERP database, explicitly named). MCP requires a writable
  replica set with `readPreference=primary&readConcernLevel=majority&w=majority&journal=true&wtimeoutMS=5000&timeoutMS=10000`.
  Validate the current production connection and approved credentials before
  applying these settings. The identity also needs permissions to the dedicated
  `<ERP database>_mcp_oauth` database. No second Mongo URI is mandatory.
  If `MCP_OAUTH_MONGO_URI` is supplied, it must name the same ERP database
  and target the same verified replica set.

The public origin must be an exact HTTPS origin without a path or query. The
runtime derives /mcp, /oauth, /login, /consent, and /connections from it. A
partial or invalid configuration fails before opening the listener. OAuth
read scopes are server-owned. Income preparation is added only under the
explicit income flag. The OAuth provider merges the configured allowed scopes
into the existing resource at startup, preserving its identity and client
links. The startup equality check still fails closed on a mismatch. For a
coordinated activation, restart with `MCP_INCOME_ENABLED=true`, verify the
advertised scope. Extend the existing approved host registration privately (see below), rather than create another client for each feature.
The existing resource verifier remains valid. Existing read-only hosts and
grants are unchanged; users must explicitly authorize the income scope, and
the ERP financial-record creation permission is still mandatory.

To roll back only income, set `MCP_INCOME_ENABLED=false`, restart and remove
the income confirmation paths from the edge. The resource returns to read-only
scopes while existing read tokens remain usable. Previously issued income
tokens can still have a valid read grant but cannot invoke any income tool
or use its confirmation pages; a refresh is narrowed to the enabled read
scopes. The flag does not delete grants: explicitly
disconnect a grant if its prior consent must be revoked permanently.

## Private OAuth preregistration (before activation)

Do this from the installed API checkout using a legitimate operator account,
with the same restricted service configuration as the target runtime and MCP
still disabled. Any private preregistration or preflight process must use the
same capability flags as the currently running production runtime,
including `MCP_INCOME_ENABLED`, `MCP_EXPENSE_ENABLED`, `MCP_PURCHASE_ENABLED`
and `MCP_AGENDA_ENABLED`,
because startup persists the resource policy. This command opens the existing
security composition and
creates a client through its operator-authorized preregistration operation. It
does not open an HTTP listener or expose dynamic client registration. It uses
an interactive terminal, not a password argument, environment variable or
printed credential.

In a private directory owned by the service operator (mode 0700, outside the
repo), make a JSON request for the resource verifier:

```json
{
  "kind": "resource-verifier",
  "name": "Gloria Finance production resource verifier",
  "redirectUri": "https://mcp.gloriafinance.com.br/verify"
}
```

The verifier callback is registration metadata only, not an exposed route.
Invoke:

```sh
bun scripts/mcp-preregister.ts /private/mcp-verifier-request.json /private/mcp-verifier-result.json
```

The command asks for ERP operator email and hidden password. The result file
must not already exist; it is created exclusively with permissions 0600.
Transfer its `clientId` and `clientSecret` into the service's secure
configuration as `MCP_VERIFIER_CLIENT_ID` and `MCP_VERIFIER_CLIENT_SECRET`.
Do not paste them in chat, shell arguments or logs. Do not overwrite or
re-register on a failed write: treat the result as incomplete and investigate
the generated client before retrying.

For each approved external host, use a separate registration request/result
file with its real, documented **exact** callback URI(s), application type and
authentication method. Never guess callbacks, use wildcards or register an
arbitrary host. The following is illustrative only, not a real registration
for ChatGPT, Codex, Claude, Meta or another provider:

```json
{
  "kind": "host",
  "name": "Approved host",
  "redirectUris": ["https://client.example.test/oauth/callback"],
  "applicationType": "web",
  "authMethod": "none",
  "scopes": [
    "mcp:church:read",
    "mcp:balances:read",
    "mcp:summary:read",
    "mcp:records:read",
    "mcp:agenda:read",
    "mcp:cashflow:read",
    "offline_access"
  ]
}
```

Use the same CLI to create a host registration. A public host result contains
the client ID and auth method; a confidential host result contains a secret and
must be handled with the same restrictions as the verifier. Registration does
not confer permissions or bypass consent: the existing ERP RBAC and OAuth
scope checks apply at execution. Never create registrations with manual
MongoDB writes or a public DCR endpoint.

## Extend scopes of an existing host (one registration per platform)

Use the same private operator CLI and original client ID; do not create another
client or change its redirect, authentication method or secret. For example, in
a private request file, add only the desired scopes enabled by the current
runtime:

```json
{
  "kind": "host-scope-update",
  "clientId": "<existing host client ID>",
  "addScopes": ["mcp:income:prepare", "mcp:income:record", "mcp:income:bank"]
}
```

```sh
bun scripts/mcp-preregister.ts /private/mcp-host-scope-update.json /private/mcp-host-scope-update-result.json
```

The result path must be new and private (0600); it contains the same client ID
and the complete allowed scope list, never a new secret. Keep the original
credential result file. This is an addition-only operation: it rejects
unconfigured scopes, disabled/non-host clients and the resource verifier.
Run once per existing platform client as an authenticated authorized operator;
do not run simultaneous scope updates of the same client (the provider API
updates the scope list as one value). When a successful write acknowledgement
is uncertain, repeat the same request with a new private result path, without
re-registering the client. Use the same capability flags as the running API.

The client registration's allowed scopes are not a grant. Existing access and
refresh tokens retain their original consent; refresh cannot gain scopes.
Configure the platform to request the newly allowed scopes with the original
client ID and callback, then explicitly reauthorize the connection. New
consent creates a fresh grant generation and revokes the previous generation
for the same user/client. ERP RBAC is still checked. No public update endpoint
or direct database edit is used.

### Reconsentimiento en el mismo cliente

La migración `20261229163000-split-mcp-grant-live-binding-index.js` permite un
PENDING y un ACTIVE de la misma tupla. En una ventana de mantenimiento MCP,
ejecutar las migraciones habituales antes de iniciar la nueva versión. El
índice nuevo se crea con escritura mayoritaria antes de eliminar el antiguo;
no se editan grants. El runtime requiere que el índice antiguo ya no exista.

Un intento PENDING no revoca al usuario. Solo se sustituye el grant activo
dentro del commit de consentimiento válido; si se cancela, expira o falla el
commit, el anterior sigue vigente. En rollback de la migración, se crea
primero el índice histórico más restrictivo: si existe una tupla con PENDING
y ACTIVE simultáneos, se rechaza ese rollback sin perder el índice nuevo ni
los grants. Resolver o cancelar los pendientes por sus vías existentes antes
de reintentar, sin eliminar datos a mano.

### ChatGPT: update the same plugin configuration

The scope extension above changes only the Gloria Finance OAuth provider; it
does not modify ChatGPT's configured scope request. For a directly connected
custom MCP server, use the existing ChatGPT plugin connection's settings and
refresh its metadata after the server change. Reauthorize the same connection
with the intended scopes. Refreshing tool metadata alone is not new OAuth
consent. See [Connect and test your plugin](https://developers.openai.com/plugins/deploy/connect-chatgpt).

For an existing directory plugin, edit the package's existing MCP server
entry in `mcp.json`. Preserve its server key, resource, provided client ID
and authentication settings; include the full intended scope set in
`extensions["com.openai"].auth.baseScopes`, including existing scopes.
In the existing plugin's dashboard upload a new version, stage the MCP change,
reconnect and scan, and publish only after approval. The staged configuration
can request a callback URL; verify the exact URI matches the registered
client, and coordinate any required callback change separately rather than
create another client or accept a wildcard. Existing installations follow the
published MCP configuration; OAuth users reauthorize when prompted without
reinstalling the plugin. See [Update your MCP server](https://developers.openai.com/plugins/deploy/submission#update-your-mcp-server).

## Composition and shutdown

Only when enabled, MongoDB is initialized before the HTTP listener. The
existing Socket.IO beforeFetch and websocket handlers remain the fallback for
every non-MCP request, including the existing webhook raw body capture.
McpHttpBoundary handles only its registered paths and delegates all other
requests to that fallback. The already validated ERP Mongo singleton is reused.
On shutdown the MCP boundary closes before the shared ERP Mongo client.

## Network and activation gate

No production proxy or deployment workflow is changed by this release. Keep
Bun bound to loopback and preserve the existing ERP vhost. Create a separate
DNS record for `mcp.gloriafinance.com.br` pointing to the authorized edge.
Obtain the TLS certificate with the existing ACME/Certbot setup before
enabling the HTTPS vhost and inspect certificate renewal. Do not expose Bun
directly.

Use the tested edge contract in
[test/SecuritySystem/infrastructure/fixtures/mcp-edge.nginx.conf](../test/SecuritySystem/infrastructure/fixtures/mcp-edge.nginx.conf)
and [TLS runbook](mcp-tls-edge-staging.md) as the source of truth:

- An exact dedicated host and the raw-path allowlist of /mcp,
  /oauth/oauth2/authorize, /oauth/gloria/login, /oauth/oauth2/consent,
  /oauth/oauth2/token, /login, /consent, /connections,
  /connections/login, /connections/disconnect and the three metadata paths.
  No /income-confirmation paths until the separate income gate.
- Exact host and Origin policy; only approved explicit header forwarding,
  override Host and X-Forwarded-Proto, do not trust external forwarding
  headers. Initially same-origin browser requests only.
- TLS 1.2/1.3, HTTP/1.1 upstream; no proxy/request buffering, no cache.
  Match login / MCP / interaction / page / metadata rate zones, connection
  limits and timeouts from the tested configuration; 16 KiB OAuth/UI,
  64 KiB /mcp. Safe logs exclude URLs, query, credentials, headers, and
  bodies.
- Validate with `nginx -t`; compare ERP health and existing webhooks before
  enabling the MCP runtime. Check HTTPS metadata and unauthenticated /mcp
  returns 401; then run an authorized read-only OAuth pilot with a controlled
  account. Review RBAC/consent and the sanitized MCP request/tool logs.
- Roll back by setting `MCP_ENABLED=false` and restarting the existing service,
  and disable the dedicated MCP vhost if required. Do not roll back ERP data
  by modifying OAuth collections. Confirm ERP health after rollback.

No staging service is required by these steps. Do not enable before the
operator, verifier, exact host registration, TLS/edge and ERP migration
gates are complete.
