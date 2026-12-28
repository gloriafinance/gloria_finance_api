# MCP production runtime (dark activation)

The MCP runtime is mounted in the API only when MCP_ENABLED=true.
The default is disabled and no MCP OAuth provider or boundary is opened when
the variable is absent or false. MCP_INCOME_ENABLED is independently disabled
by default.

## Required production configuration

Set these values in the existing secret/config mechanism; never commit them,
put them in a command line, or log them:

- MCP_ENABLED=true
- MCP_PUBLIC_ORIGIN=https://mcp.gloriafinance.com.br
- MCP_OAUTH_SECRET (at least 32 characters)
- MCP_OPERATOR_USER_IDS (comma-separated existing ERP user IDs)
- MCP_VERIFIER_CLIENT_ID
- MCP_VERIFIER_CLIENT_SECRET
- MCP_BROWSER_ORIGINS (optional exact HTTPS origins, comma-separated)
- MCP_INCOME_ENABLED=false initially
- MCP_OAUTH_MONGO_URI is optional. When absent, the existing MONGO_URI
  is used. It must target the same approved replica-set topology when set.

The public origin must be an exact HTTPS origin without a path or query. The
runtime derives /mcp, /oauth, /login, /consent, and /connections from it. A
partial or invalid configuration fails before the listener starts. OAuth read
scopes are server-owned. Income preparation is added only when the explicit
income flag is true.

## Composition and shutdown

MongoDB is initialized before the HTTP listener. The existing Socket.IO
beforeFetch and websocket handlers remain the fallback for every non-MCP
request. McpHttpBoundary handles only its registered paths and delegates all
other requests to that fallback. On shutdown the MCP boundary closes before the
shared ERP Mongo client.

This is a dark release mechanism, not a public activation procedure. It does
not register OAuth clients, create a verifier, change Nginx, expose a port, or
enable income. Registration must be performed privately by an operator using
the existing McpSecurity preregistration API and secure secret storage. Never
create registrations with direct Mongo writes or a public DCR endpoint.

## Network gate

Keep the API bound to loopback and put the dedicated
mcp.gloriafinance.com.br Nginx server in front of it. Nginx must allow only
the exact MCP/OAuth/metadata/connection paths, overwrite trusted forwarding
headers, disable proxy buffering, and apply the tested request, connection,
and rate limits. Keep the income-confirmation paths absent until income is
explicitly enabled. Validate the Nginx configuration and certificate before
a controlled read-only OAuth test.
