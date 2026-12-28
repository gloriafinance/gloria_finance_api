# P1 · Account receivable / LOAN tenant isolation

Isolated main candidate, initially reproduced on
`f7a71ce54adbe991703dd87fe8bc955e9ab31f7a`, rebased without source changes
on published main `324154a91a18732a9cb14407b30ab21972e46a7d`, and updated
against `84cfc858e1d43d865345af20507dc9c3c3e78d84` (2.24.2).
Do not merge or deploy without an explicit release decision. No MCP,
#208, migration, dependency or workflow changes; #207 is already in base.

## Reproduction: actual HTTP boundary

`POST /api/v1/account-receivable`, `PermissionMiddleware` and
`Can("accounts_receivable", "manage")`. Valid authenticated actor A
with manage permission and knowledge of another church's catalog IDs
was sufficient to reproduce the defect, using only local synthetic
churches and MongoDB 7.0.26 replica set, Bun 1.5.0, real JWT/RBAC,
controller and repositories. The notification queue adapter was stubbed
locally; no external message was sent.

- A without permission: 403.
- A with B's concept and B's account: **201**. A's receivable persisted
  with concept B, financial record/master/bank movement B, B balance
  100→74.75, A100 unchanged; one notification addressed to A.
- A with own concept and foreign account: 201, B balance 100→74.75,
  receivable A and financial effects B.
- A with foreign concept and own account: 201, A balance 100→74.75,
  foreign concept used in A's records.
- Even a legitimate own LOAN notified before its ledger record: the
  external-adapter stub read AR=1 and financial records=0 at dispatch.

The cause was the unscoped concept lookup in `CreateAccountReceivable`,
followed by AR insert and notification, then the unscoped second concept
and account lookup in the controller using selected account's church
to decide record tenant. These three negative HTTP cases, plus the
notification ordering requirement, failed intentionally on the unchanged
main source. No real data, accounts or banks were accessed.

## Source correction

The existing `CreateAccountReceivable` use case is the sole creation
caller from the HTTP controller. It now resolves concept for **all**
types and account for LOAN by standard `one({churchId, ID}, {transaction})`
with scalar ID and owner predicates in the same query: equality on
strings in MongoDB also matches array elements, so array values are
excluded. The lookup contract returns the matching entity or not-found;
no duplicate ownership checks after hydration. Identifier input is
validated once in the HTTP validator; the controller trusts auth and
FindChurchById, passes the authenticated tenant and does not copy the
Church aggregate into the request.
No new finder. The controller passes explicit data, not the raw body
spread; actor and symbol/tenant come from auth as before. Preserve the
existing AR actor name and LOAN ledger actor user ID, both from JWT.

The existing `DatabaseTransaction.run` covers prevalidation, AR upsert
and **the same transaction** passed to `CreateFinancialRecord.execute`
for LOAN. The ledger amount comes from the created AR's initial domain
total (the same valid numeric installment amounts, no new rounding or
currency conversion). The fixture verifies 10 + 15.25 = 25.25 in both AR
and ledger, with the exact corresponding bank movement and balance. Status/source, concept mapping and account currency behavior
remain unchanged; no universal active policy added. No additional
commitment or ledger artifact for other types.

The controller notifies CONTRIBUTION/LOAN only after the transaction
returns successfully. The validator, AR use case and notification
service no longer log the raw payload/debtor PII; direct LOAN use-case
call also avoids its previous raw job arguments log. Other shared
financial logging is unchanged, not a generalized logging audit.

External notification remains the existing best-effort queue behavior:
a failed dispatch after commit is caught, the confirmed loan stays
committed and HTTP remains 201. No transactional outbox/delivery guarantee,
no automatic create retry, no claim of idempotency on an unknown response.
Reconcile the ledger before retrying a request whose result is uncertain.

An existing corrupted **own** BANK account pointing to a foreign bank
is the separate catalog/common-effect defect addressed in DEV06.2
integration and the pending BANK origin ticket. This hotfix is isolated
to the LOAN/AR tenant source and does not include those broader changes.

## Web contract and tests

Actual web main `6deed18407d8bf0228d146cc7b21648c43c75e5a`,
with unchanged receivable consumer from the initial audit,
`src/components/commitments/AddAccountReceivableModal.tsx`: LOAN chooses
OUTGO concept and account, numeric installment values and dates; frontend
also includes legacy churchId, createdBy and symbol. The existing API
service `src/services/accountReceivableApiService.ts` sends JSON or a
multipart file (non-CASH LOAN), object fields JSON-serialized as strings.
The same valid contract still works; auth remains authoritative for the
legacy metadata. The current backend ignores the attachment on create;
this hotfix preserves that behavior and does not add upload/voucher.
No web change or preview is needed for this source fix.

Local real HTTP fixture with JWT/RBAC and external queue stub:

```sh
# MongoDB replica set on loopback, disposable DB only.
export MONGO_TEST_URI='mongodb://127.0.0.1:38173/gloria_loan_synthetic?replicaSet=gloria-loan-p1&serverSelectionTimeoutMS=5000'
export CACHE_DRIVER=memory NODE_ENV=test BUCKET_FILES=synthetic-test-bucket LOAN_HTTP_TEST=1
bun test --config=test/fixtures/bunfig.loan-http.toml test/AccountsReceivable/integration/loanTenant.integration.spec.ts
```

The config loads only the app-directory stub (no production bootstrap),
not the general test preload that mocks authorization. The fixture checks:
real permission, both foreign/mixed combinations, exact missing/malformed
and stored ambiguous IDs, all other concept types, valid JSON and actual
multipart, actor/tenant from auth, exact balance/master/movement and AR,
postcommit notification, and a synthetic failure after bank movement
was written inside the real transaction (in-transaction assertions
observe all staged effects, then rollback all; no payment notification).
The notification adapter failure case verifies one confirmed loan, never
a second create and no claim of delivery.

## Revalidation on main 2.24.2

The unchanged manual-record HTTP fixture from main 84cfc858 fails the
same test on both the base and this candidate: `rejects inactive, corrupt
or foreign catalog accounts and concepts before upload`, at line 441
(expected 400, received 201 in the active-field loop). This is an
existing main result following the independently changed controller;
the LOAN hotfix does not touch the manual controller, middleware or
fixture. Both executions: 9 pass, 1 fail, 88 assertions. Core finance
transaction suite: 49 pass / 248 assertions on each exact tree.
LOAN HTTP: 9 pass / 65 assertions, including scalar stored tenant and
catalog IDs, numeric installment totals and all prior effects.

## Release gate

No change to the valid web contract, so no mandatory paired frontend
release. Main push nevertheless triggers automatic API deployment,
migration and restart: retain draft, verify exact SHA and CI, inspect
pending migration state and backup/rollback readiness with the operator
before any authorized release. No automatic production action, no
actual data remediation or claim previously affected records were repaired.
Strict access correction is independent of the #207 coordinated release
and timestamp migration #195.
