# Purchase idempotency

Purchases initiated by Gloria Assistance carry a `sessionId`. For cash
registrations, `Purchase` derives `purchaseId` as:

```text
urn:purchase:<sha256(JSON([["churchId", churchId], ["sessionId", sessionId], ["operationType", "PURCHASE"]]))>
```

The JSON array uses fixed, labelled components so delimiter characters in an
input cannot create an ambiguous identity. Manual purchases keep the existing
random `urn:purchase:<uuid>` identity. Credit purchases also keep their
existing behavior.

`RecordPurchase` performs the deterministic lookup inside the existing MongoDB
transaction. The linked financial records are queried by church, purchase
reference type, and deterministic purchase identity. An existing purchase is
accepted only when its stored purchase data and exactly one linked financial
record match the request. Only `CLEARED` and `RECONCILED` records are valid;
`VOID`, missing, orphaned, or multiple records raise
`PURCHASE_OPERATION_CONFLICT`. This also prevents a retry after the purchase
document was physically removed from recreating a cancelled operation. The
application does not recreate financial records, repair partial data, or remove
historical records.

Items are compared by array length and the `name`, `quantity`, `price`, and
optional `total` values in array order. The comparison does not depend on JSON
object property ordering. An omitted `total` is different from an explicit
zero. `sessionId` is an internal Assistance-only input and is rejected by the
manual HTTP purchase and credit endpoints before any invoice file is merged or
uploaded.

The optional `items.total` field preserves the documentary net amount returned
by Gloria Assistance. It is not recalculated from `quantity * price`, and the
purchase's `total` remains the sole amount used by the financial record. This
is an embedded additive field, so no migration or backfill is required:
historical and manual documents without `items.total` remain valid and keep
their existing behavior.

The web frontend already sends and displays item totals. A historical frontend
fallback may display zero when a read response omits `items.total`; this is
documented as an independent observation and is not changed by this API PR.

The `purchases.purchaseId` unique index is created by
`20261216140000-add-purchase-id-unique-index.js`. The migration checks for
historical duplicates first and aborts without deleting or merging documents.
It also creates the collection when needed on a new database and is safe to run
again; `down` is safe when either the collection or index is absent. The
repository declares and ensures the same index at first access.

The read-before-write is not the concurrency guarantee. When two transactions
try to insert the same identity, MongoDB's unique index elects one winner. A
duplicate-key error for that purchase index is handled only after the losing
transaction has aborted; the committed winner is loaded and validated. Other
`E11000` errors are rethrown unchanged.

The guarantee depends on MongoDB transactions being available through a real
replica set or Atlas. The transaction does not coordinate Redis, BullMQ, or
external services; the Telegram orchestration handles those integrations around
the same deterministic financial operation.

Telegram purchase registration stores the validated Assistance extraction in
`telegram:assistance:state:v4:<encoded churchId>:<encoded userId>:<sessionId>`.
Automatic registration jobs use the `telegram-assistance-registration-` prefix;
manual continuations use `telegram-purchase-registration-`. Jobs with the old
pre-activation identity are not treated as registration jobs, so historical
extractions cannot register accidentally. Notification delivery generations are
updated by parsing and serializing the state in TypeScript, then using Lua only
for an atomic raw-value compare-and-set. This preserves empty arrays, `null`
values, the complete Assistance payload, and the existing 48-hour TTL; a stale
worker cannot overwrite a later notification state. A registered purchase is recovered
from `REGISTERED` for notification delivery only, while an extraction retry
re-enters `RecordPurchase`, which validates the deterministic purchase and its
financial record without creating a duplicate.
