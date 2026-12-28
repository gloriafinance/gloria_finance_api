# MCP production runtime (dark activation)

The MCP runtime is mounted in the API only when `MCP_ENABLED=true`.
The default is disabled: no MCP OAuth provider, database initialization or
boundary is opened on behalf of MCP. Normal ERP bootstrap is unchanged.
`MCP_INCOME_ENABLED` is independently disabled by default. Both flags accept
only the literal strings `true` and `false`.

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
- `MCP_INCOME_ENABLED=false` initially.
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
advertised scope, and privately preregister the approved income-capable host.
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
same `MCP_INCOME_ENABLED` value as the currently running production runtime,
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

## Paid purchase candidate (DEV-10, opt-in)

`MCP_PURCHASE_ENABLED=false` by default. When explicitly enabled, add the
`mcp:purchase:prepare` scope to an authorized host registration and user
consent; the existing ERP permission `purchases:manage` is still required.
No new payment capability, credit purchase, supplier or accounts payable
workflow is exposed. Existing income and read scopes are unchanged.

Add the exact first-party HTTPS routes to the MCP Nginx allowlist, only
before opting in: GET `/purchase-confirmation`, POST
`/purchase-confirmation/confirm` (query exactly one operationId; raw
application/pdf, 5 MiB maximum), POST `/purchase-confirmation/cancel` (JSON,
existing 16 KiB limit). Keep the existing origin/Host restrictions,
cookie forwarding, rate and timeout policy. Safe access logs must record
only the fixed route name, not query, cookie, filename or PDF. Set
`client_max_body_size 5m` on the exact confirm location, preserve other
limits. No production changes made by this PR.

The SDK prepares structured invoice data only. No invoice URL, file path,
base64, external fetch or client-supplied actor/tenant may enter the tool.
The user opens first-party confirmation, reviews amount/tax/items/center/
account/concept and attaches the real PDF. The original PDF is parsed and
stored using the existing storage service (single PDF needs no merge).
The PDF is not independently interpreted or a proof the contents match
the fields; the human confirms that. The ERP accounting case is the
existing `RecordPurchase`; both its writes and draft receipt are inside
the same Mongo transaction. The existing REST/Telegram idempotency
sessionId is not changed or used. Storage cleanup removes a losing upload
only when its reference is proven unused, never based solely on an
unacknowledged commit. An unresolved commit may leave an orphan upload for
operational investigation; it must not delete a possibly referenced invoice.

Test through the synthetic OAuth/SDK boundary (no production URI):
```sh
MONGO_TEST_URI='mongodb://127.0.0.1:39127/gloria_dev10?replicaSet=dev10' \
CACHE_DRIVER=memory NODE_ENV=test BUCKET_FILES=synthetic-mcp-test CLOUD_PROVIDER=gcp \
bun test test/SecuritySystem/infrastructure/McpHttpBoundary.integration.spec.ts \
  -t 'prepares paid purchases'
```
