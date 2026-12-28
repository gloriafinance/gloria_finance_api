# DEV06.2 · Ownership of shared financial effects

Scope: isolated integration branch from `8e6a84ec7490c1cb309d7601591597bf0b685df8`.
No MCP write, no changes to CASH status, business accounting, active-state
policy of automatic/historical flows, migrations, production or deployment.

## Reconciliation with published main

The historical findings below predate the published REST corrections
#207, #210 and #209. Reconciliation takes their typed HTTP/lookup
contracts as authoritative. Bank lookup is the same main implementation;
callers trust the result or not-found. Shared effect ownership, the
snapshot/current account binding, recurring reference/payment CAS and
persisted status-update identity are preserved. Comparisons between
separate domain snapshots or embedded owner vs root remain meaningful;
redundant post-lookup ID getters and repeated authenticated-context
checks are not part of the new contract. No new production release,
historical data repair or MCP write endpoint.

## Reproduction on the exact base

Two direct application-layer calls, on real local MongoDB 7.0.26 replica
set with synthetic churches, accounts, banks and recurrence. No provider
calls, production data or assumption of external exploitation.

- Church A's stored bank availability account references a bank embedded in
  church B. A normal income record for A (+100) changed A's balance
  1000→1100, created record + master and a bank movement for **church B**.
  The previous movement use case resolved bank by ID alone; movement owner
  came from the returned bank, not the financial record.
- A record on A with B's recurrence ID, competence and matching deterministic
  banking reference closed B's current payment: A balance 1000→900, one
  record, availability/cost-center masters and bank movement, and B's
  `currentPayment` disappeared. This was possible because the shared use
  case looked up recurrence by ID alone and closed it if reference matched.
  This fixture is an **internal queue/corrupt-data** scenario, not evidence
  that an outside caller can submit that recurrence payload.

## Real caller boundaries

`FinancialRecord.controller.ts` (#206) derives tenant/actor and only accepts
manual record fields; a legitimate user with `financial_records:create`
can still select an owned availability account already linked incorrectly
to a foreign bank. That corrupt link can reach the shared effect. The other
origin noted separately: `AvailabilityAccount.controller.ts` POST uses
`financial_configuration:availability_accounts`, accepts a bank selector
and calls unscoped `FinBankByBankId`. `CreateAvailabilityAccount.validateSource`
checks presence and global availability-source uniqueness, not bank ownership.
With permission, knowledge of a foreign bank ID and no existing availability
account using that ID, a cross-link is possible by code inspection; no
real-world attack was performed. The update route changes only name/active,
not bank source. Provider-created accounts come from a bank connected for
the authenticated church via the existing event subscriber. Correcting
catalog creation/other banking endpoints is separate from the effect invariant,
which now rejects even an existing corrupted link.

Separate source finding (not modified): `POST /api/v1/account-receivable`,
`accounts_receivable:manage`, LOAN branch of `AccountReceivable.controller.ts`.
After creating the receivable under the authenticated church and invoking
`NotifyPaymentCommitment`, it looks up both concept and availability account
by ID alone, then passes the selected account's church as the record tenant.
With a valid LOAN request, permission and knowledge of foreign concept and
account IDs, both from B, the common ownership equality could be satisfied
for B even when the request belongs to A. Also the receivable's original
concept lookup in `CreateAccountReceivable` is ID-only. This is static
reachability, not an executed REST exploit. A separate P1 should prevalidate
tenant-bound catalogs before creating the receivable/notifying and derive
tenant from authenticated context.

Other creation callers: queue job, AP/AR payments and the LOAN controller,
purchase registration,
contribution settlement, Telegram expense (Telegram purchase delegates to
purchase recording), recurring financial registrar. Their existing
tenant/actor and catalog decisions are unchanged; shared ownership guards
apply before storing new financial history. Transfers bypass the ordinary
creation use case but use the same account movement effect with explicit
tenant; cancellation and bank reconciliation use stored financial record
identity. The status update callers are `BankStatementReconciler`,
`LinkBankStatementToFinancialRecord`, cancellation and the update job,
all processing existing records, not a create command.

Recurring manual execution resolves recurrence by ID + church; the provider
confirmation flow looks up the persisted current payment by external reference
and external account/church and rechecks the deterministic reference. The
registrar creates the record ID/reference from recurrence/competence, not
manual REST input. These upstream checks are not substitutes for the common
invariant, especially if queued data/storage is inconsistent. No claim of
public recurrence reference injection.

## Common guarantees

- New record: account, financial concept and optional cost center snapshot
  must belong to the record's exact scalar church, with explicit ID.
  No normalization, no active-state expansion. Existing exact idempotent
  record lookup remains first; retry does not reapply effects or require
  historical configuration to stay unchanged.
- Realization, cancellation and transfers: the expected church is passed
  into the shared account movement. Read the actual account by exact
  `one({churchId, availabilityAccountId}, {transaction})` and check IDs
  after hydration. Bank type/source identity must match the immutable binding
  (admin updates change name/active only). An account may be renamed or
  deactivated after a queued snapshot; preserve the snapshot name and symbol
  as previously, neither convert nor refresh historical currency. No active
  check is added. A corrupt symbol is not repaired by this tenant invariant.
  `FinanceRecord.create` and `fromPrimitives` already require an account;
  no live caller creates a FinanceRecord PENDING without one. Online
  contributions and purchases may have their own absent-account state, but
  when turned into financial history their callers require the account. Missing
  or ambiguous current account fails before balance/master effects.
- Embedded bank: inherited Criteria 2.3.0 `one` would hydrate the root Church
  as a Bank, not the embedded entity. The repository override accepts only
  `{churchId, bankId}`, preserves the transaction session, and rejects
  unsupported joins/relations. One bounded query (`limit(2)`) detects
  ambiguous roots and exact scalar embedded-ID ownership; root context is
  authoritative for historic missing embedded church IDs, explicit conflicting
  owner or URN-derived owner mismatch rejects. No new finder, no broad
  changes to preexisting bank lookups. Bank effect uses expected church;
  the existing transaction aborts all prior financial effects if lookup fails.
  No index/migration introduced as part of this change.
- Cost-center effect: check the actual retrieved embedded center's exact
  church and ID before incrementing its master. Historical cancellation can
  still reverse inactive owned accounts and centers; no requirement that
  old concept/recurrence configuration remains currently active.
- Status update: lookup persisted record by exact ID + church and verify
  hydrated identity. No fallback upsert of the incoming DTO; only persisted
  data is modified, preserving immutable identity/amount/actor/catalog.
  Missing account at a realization transition fails rather than creating
  a partial effect. Existing reconciliation/cancellation status rules remain.
- Recurrence: require complete recurrence ID, valid competence and exact
  matching `reference.type/entityId`; lookup actual recurrence by exact
  church + ID inside the transaction. For a bank recurrence, verify existing
  deterministic external reference and matching current payment's
  competence/account/bank. Close only that payment via the preexisting
  compare-and-save, requiring matched result. A missing or mismatched
  association cannot create history or close another recurrence.
  Manual/history jobs do not require a current bank payment or renewed active
  configuration, and no new amount/status/current-concept validation is added.
  Equivalent committed-record retries return existing history first.

A fail-closed transaction does not repair already-corrupted history or
catalog data. No multi-document lock or stronger concurrency guarantee is
claimed; the confirmation/revocation concurrency work is a separate gate.
No production investigation or data repair was performed.

## Local regression

Use a dedicated loopback replica set with synthetic data only. From the
candidate tree:

```sh
export MONGO_TEST_URI='mongodb://127.0.0.1:38172/gloria_dev062_synthetic?replicaSet=gloria-dev062&serverSelectionTimeoutMS=5000'
export CACHE_DRIVER=memory NODE_ENV=test BUCKET_FILES=synthetic-test-bucket
bun test test/Financial/integration/financialTransactionConsistency.integration.spec.ts
export MANUAL_RECORD_HTTP_TEST=1
bun test --config=test/fixtures/bunfig.manual-record-http.toml test/Financial/integration/manualFinancialRecord.integration.spec.ts
```

The transaction suite includes synthetic cross-tenant bank and recurrence
rejections/rollback, missing and ambiguous IDs/root/embedded owner,
recurrence identity and retry, fabricated status update, transfer/cancellation
rollback and cost-center mismatch, with existing legitimate AP/AR,
purchase/Telegram, transfer, cancellation, and master rebuild regressions.
Source fixture owner/reference fields reflect the actual application
registrar rather than inventing absent ownership.
