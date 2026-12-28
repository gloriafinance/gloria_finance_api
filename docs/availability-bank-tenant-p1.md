# P1 · Availability BANK source tenant isolation

Draft isolated main candidate based on `324154a91a18732a9cb14407b30ab21972e46a7d`.
No MCP integration, migration, data repair, workflow or deployment.

## Reproduction

With real JWT/RBAC `financial_configuration:availability_accounts` on
`POST /api/v1/finance/configuration/availability-account`, synthetic
actor A and known unlinked bank B ID: 201 persisted A's availability
account linked to B. No permission: 403. A also had
`financial_records:create`. A's second POST to the already-corrected
manual financial record endpoint using the newly created **own** account
returned 201: A's record, A account balance 100 → 125.25, and **B's bank
movement** of 25.25. The valid A→A control also passed.

This was reproduced exclusively on Bun 1.5.0 and local MongoDB 7.0.26
replica set with synthetic banks made by Bank.create (real URNs).
No real movement, provider request, storage upload or external message.

## Correction

The controller keeps the authenticated tenant and the existing string bank
ID request. Instead of the unscoped FinBankByBankId lookup, the existing
CreateAvailabilityAccount use case resolves BANK source once via
`IBankRepository.one({ churchId, bankId })`. The same use case is called
by the existing Asaas connection subscriber; its in-process event now
passes the persisted bank's ID, not a Bank object. No public contract
change or alternative path. Bank snapshot and global duplicate check are
preserved; no change to CASH/WALLET/INVESTMENT, balances, or active rules.

Criteria 2.3.0 inherited one() hydrates the Church root instead of its
embedded Bank. The narrow override uses the embedded lookup reviewed
in integration #208 with a typed tenant/bank filter and transaction option: exact scalar root, one matching embedded scalar ID,
explicit embedded owner if present, and URN-derived owner agree; ambiguous
roots/banks fail closed. Legacy missing embedded owner is accepted only
from the proven exact root, not an alternate owner. Source ID validation
is centralized in CreateAvailabilityAccount; consumers trust the exact
repository contract and handle only not-found. No new finder; the
existing unscoped legacy findById consumers remain unchanged.

Existing duplicate precheck is preserved, not a new concurrency uniqueness
guarantee. No change to persistence schema. Sanitized raw validation and
creation-event logs in the touched path.

## Validation

```sh
# Existing isolated replica set on local loopback, disposable DB only.
export MONGO_TEST_URI='mongodb://127.0.0.1:38219/gloria_bank_synthetic?replicaSet=gloria-bank-p1&serverSelectionTimeoutMS=15000'
export CACHE_DRIVER=memory NODE_ENV=test BUCKET_FILES=synthetic-test-bucket
AVAILABILITY_BANK_HTTP_TEST=1 bun test --config=test/fixtures/bunfig.manual-record-http.toml test/FinanceConfig/integration/availabilityBankTenant.integration.spec.ts
MANUAL_RECORD_HTTP_TEST=1 bun test --config=test/fixtures/bunfig.manual-record-http.toml test/Financial/integration/manualFinancialRecord.integration.spec.ts
bun test test/Financial/integration/financialTransactionConsistency.integration.spec.ts
```

Real JWT/RBAC, controller, subscriber and repositories, external adapters
stubbed. Rejection before writes, malformed/ambiguous root/embedded IDs,
foreign URN without embedded owner, valid legacy and own banks, duplicate,
provider own/foreign, normal manual deposit and alternate account types.

## Residual P1 / release gate

**This only closes the creation origin.** An existing corrupted own BANK
availability account referencing another church's bank can still trigger
a foreign movement: main's shared RegisterBankMovement uses unscoped
findById. The minimum common-effect backport from #208 is a separate
hotfix; no claim that historical links are safe or that data was repaired.
Other banking mutations/reads are outside scope.

Main push auto deploys API and runs migrations. Retain DRAFT NO MERGE;
no production release without explicit operator approval and the relevant
preflight. No mandatory paired web release, since existing BANK string
source and valid non-BANK contract are preserved. Web main
`6deed18407d8bf0228d146cc7b21648c43c75e5a`:
`dashboardApiService.ts` declares source?: string (required for BANK);
`AccountsTab.tsx` passes the selected or newly created bank ID. No web files
were changed.

## Complementary bank movement contract (child of #210)

For the separate common-effect correction, the existing
`RegisterBankMovement` receives the financial record or transfer's
churchId and looks up its bank using the same exact tenant-bound
`one({churchId, bankId}, {transaction})` contract. There is no second
bank validator. The existing historical account source check rejects
missing or non-string IDs before this lookup. If the bank does not
belong to the operation church, the existing transaction aborts all
staged effects, including any first transfer leg. Cancellation preserves
the original committed record and effects on failure.

No changes to other account/record/recurring invariants, existing
status/amount semantics, external provider calls or historical data.
The core transaction suite includes the ownership/rollback assertions
for realization, transfer and cancellation, in addition to existing
legitimate-path and idempotency tests. This is a child candidate only,
not a deployment or repair of previously stored documents.
