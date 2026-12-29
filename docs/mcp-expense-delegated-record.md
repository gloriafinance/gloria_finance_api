# MCP delegated recording of paid expenses (DEV-11)

This feature provides an **opt-in** conversational path for an expense that has
already been paid. It does not pay money, move funds, record purchases or
income, and it does not change the existing Financial, FinanceConfig or
Telegram use cases.

## Authorization boundary

- `mcp:expense:prepare` remains the permission to create an immutable pending
  operation. It cannot confirm that operation through MCP.
- `mcp:expense:record` is a separate, server-owned scope. The single feature
  flag `MCP_EXPENSE_ENABLED=true` advertises both preparation and recording;
  it defaults to `false`, which disables both scopes.
- Each scope still requires explicit OAuth consent. Clients without the
  recording scope use the existing first-party confirmation link.
- A grant must contain both scopes to prepare and then record an operation.
  Existing grants do not gain the new scope implicitly and must re-consent.
- Both preparation and delegated recording require the existing
  `financial_records:create` permission, resolved fresh for the current
  membership and role. No new ERP permission, role, or data migration is
  required.

## Conversational contract

The host should ask only for missing information, show the exact persisted
summary (amount, date, currency, account, concept, cost center and
description), and request approval in the current conversation before calling
`confirm_expense({ operationId })`. The OAuth grant is delegated authorization;
it is **not** cryptographic/server-verifiable proof that a human approved the
specific call. The tool descriptor must not claim otherwise or use a model
boolean as proof.

`confirm_expense` records the exact operation only when its current grant,
client, user and church match the persisted operation. It reuses the existing
CAS claim, FinancialRecord use case, transaction and durable receipt path used
by the first-party confirmation page. Delegated replays return the existing
receipt only while that exact caller grant remains authorized; first-party
terminal receipt behavior is unchanged. The tool is marked non-read-only,
closed-world, idempotent for the same operation, and potentially destructive
because accounting records and balances are changed.

## Release posture

The flag controls capability availability, not delegated access. Before
activation, run synthetic replica-set coverage for disabled opt-in, scope and
grant mismatch, membership, revocation, expiry, idempotency, no-ledger-before-
confirm, successful ledger side effects, and first-party browser regression.
