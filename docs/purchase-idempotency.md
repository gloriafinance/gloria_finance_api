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
transaction. An existing purchase is accepted only when its stored purchase
data and exactly one linked financial record match the request. A mismatch or
an incomplete historical operation raises `PURCHASE_OPERATION_CONFLICT`; the
application does not recreate financial records or repair partial data.

The `purchases.purchaseId` unique index is created by
`20261216140000-add-purchase-id-unique-index.js`. The migration checks for
historical duplicates first and aborts without deleting or merging documents.
It is safe to run again after the index has been created. The repository also
declares the same index so a missing index fails explicitly at first access.

The read-before-write is not the concurrency guarantee. When two transactions
try to insert the same identity, MongoDB's unique index elects one winner. A
duplicate-key error for that purchase index is handled only after the losing
transaction has aborted; the committed winner is loaded and validated. Other
`E11000` errors are rethrown unchanged.

The guarantee depends on MongoDB transactions being available through a real
replica set or Atlas. The transaction does not coordinate Redis, BullMQ, or
external services, and no automatic Telegram purchase registration is part of
this change.
