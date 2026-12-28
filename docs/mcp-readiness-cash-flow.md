# Cash flow: source contract and first MCP wave (DEV-03.5)

This change hardens the existing direct cash flow report in `Reports`; it
does **not** register a tool, enable an MCP route, deploy, migrate data, or
change the underlying accounting model.

## Existing consumers and authorization

- `CashFlowController` uses `Can("financial_records", "reports")` for report,
  details and export, with the existing permission middleware. The fixtures
  grant this exact permission to ADMIN, PASTOR, TREASURER and CONTADOR, not
  MEMBER. The future MCP tool requires its own explicit scope **and** the
  current exact permission `financial_records:reports`; no implied privilege
  from a role name, superuser or another permission.
- The web consumer at main `ec10ec1e81d15391b2227106cc2e09bff0976e3a`
  (`src/services/cashFlowApiService.ts`, `src/components/CashFlowReport.tsx`)
  already requires and always sends `symbol: string`, calendar dates via
  `formatToApiDate`, and group day/week/month. It does not send a church
  selector. Its report, details and CSV/PDF requests retain the same response
  shape and valid filters, including projection. No web change is necessary.
- Flutter main `e50cc52f4a3951f13596729c5480d84dc8cfa5fc` contains
  localized cash flow text, but no direct cash flow API consumer in its
  current `lib` (no `/reports/cash-flow` call). There is no documented
  timestamp query contract: the generated OpenAPI operations do not declare
  query parameters. The direct report accepts exact calendar dates
  YYYY-MM-DD, not arbitrary timestamps, rollover dates, whitespace or
  arrays. Both UTC boundaries are inclusive through 23:59:59.999.
- REST derives churchId exclusively from the authenticated context.
  A missing selector is valid; a supplied selector must equal the exact
  authenticated churchId, otherwise 403 before accessing the repository or
  export. Missing/invalid auth tenant also gives 403.
- Currency is now mandatory at the report/details/export boundary and
  persistence contract. A blank, padded, missing, non-string or array
  symbol is invalid. The exact symbol is taken from the embedded financial
  record availability-account snapshot, not a current account or the
  church's default. There is no currency conversion, case normalization
  or replacement with R$. A valid requested symbol with no matching activity
  produces an empty series and zero (or existing opening balance), in that
  **requested** symbol; it does not prove that the currency is configured.

## Realized report semantics

- The source is `CashFlowMongoRepository`, a native aggregate on
  `FinanceRecord` using the existing `MongoRepository.collection()`.
  Criteria 2.3.0 `one/many/list` materialize documents; they cannot express
  indexed pre-period sum, grouped bucket totals and Mongo window functions.
  No additional finder, parallel validation query or index is introduced.
- Include exact scalar tenant, realized status CLEARED/RECONCILED,
  `financialConcept.affectsCashFlow === true`, and realized flow types
  INCOME/INIT_BALANCE (entry) or OUTGO/PURCHASE (exit). PENDING and VOID
  do not affect historical cash flow. Original VOID and REVERSAL VOID are
  excluded per `docs/financial-record.md`; no cancellation accounting is
  changed. Existing excluded epoch sentinel is preserved.
- Opening balance is the signed cumulative eligible activity strictly
  before startDate; entries/exits/net are the selected interval. The source
  uses the actual execution date (not accrual/accounting competence date).
  Buckets are UTC day, week starting Sunday, or calendar month, sparse
  (only periods with matching activity). A first bucket can begin before
  the requested start if the start is within a week/month; only records in
  the requested interval contribute to that bucket. Running balance
  uses the existing net per bucket rounded to two decimals plus opening;
  closing balance is the last running balance or opening + net if no
  periods. This is direct realized flow, **not** today's available bank
  balance; summary and rounded bucket totals can differ by rounding.
- A realized row in the tenant and relevant date range, including all
  pre-period activity for opening, with missing or invalid currency blocks
  the result: its currency cannot be assigned safely. One explicit legacy
  exception preserves published currency-filtered REST behavior: object-shaped
  availability-account snapshots with BSON missing (not null) symbol dated
  strictly before 2026-01-01 UTC are excluded, never inferred from current
  account or church currency. Existing valid pre-2026 symbols count normally.
  The existing opening/summary aggregates count excluded legacy records
  separately (before start/in range); these records never contribute or form
  buckets, details or projection averages. Excluded rows are outside the
  currency total, so amount validation applies to included rows. The MCP
  response includes coverage counts and a warning when either is nonzero:
  identified-currency figures only, not an exact historical balance. REST
  and PDF use the existing messages fields for the warning; CSV layout and
  currency-filtered rows remain unchanged. No record or currency is backfilled.
  This is an explicit historical exception, not a fallback for 2026+ or
  malformed snapshot symbols. Other valid symbols
  are excluded before aggregation, including any invalid amount in a
  known different symbol. The query retains indexable tenant/status/date
  predicates and checks exact scalars with `$expr` (Mongo equality alone
  may match arrays). The eligible accounting amount must be a finite BSON
  int/double or exactly representable legacy long. No Decimal128, null/
  missing, strings, arrays, booleans, NaN or infinities. Invalid rows are
  marked and counted within each existing aggregation, not silently
  dropped by `$sum`; non-finite totals also fail. Details reject malformed
  rows before returning any result. Existing rounding is preserved.
- Three existing queries (opening, summary, series) remain separate reads;
  this is not a multi-document snapshot and concurrent postings can change
  results between the queries. The source computes opening from the
  preceding history, so work depends on the tenant's historical activity.
  Projection, if requested by existing REST consumers, retains the original
  historical average, anchor and bucket generation; it is **not** part of
  the first MCP wave. Forecast anchor when no activity occurs near the end,
  and modeling future commitments, are separate concerns.

## DEV-04 tool contract (gate, not implemented here)

Required args: exact `symbol`, strict real calendar `startDate/endDate`,
exact `groupBy` (day/week/month), at most **366 inclusive calendar days**
and historical realized data only. The tool obtains tenant server-side
from current authorization; must not accept tenant/account/cost center
selectors, projection, arbitrary text, or details/export. The boundary
must reject unknown or nested extra arguments, no coercion. The tool
calls the existing `CashFlow` use case once with `includeProjection: false`,
validates date range/finite results and projects only:

- requested symbol, start/end UTC and groupBy;
- summary openingBalance, entries, exits, net, closingBalance;
- series period as exact ISO UTC, entries, exits, net, runningBalance;
- coverage counts for excluded legacy missing snapshot currencies before start
  and within the interval, plus explicit partial-coverage warning or null.

No internal record/account/center IDs, names, descriptions, vouchers,
PII, forecast, internal validity counters or raw database documents. Empty
buckets are not synthesized; no cross-currency combined report. Existing
MCP deadline/rate and fresh authorization gates apply; the operational
latency of large tenant histories still requires measurement before
enabling production traffic.

## Evidence

Synthetic MongoDB 7.0.26 single-member replica set, Bun 1.5.0,
Criteria 2.3.0, no production credentials or data. Command monitoring of
the real repository confirms **three** historical aggregates. With
2,000 unrelated-tenant records plus 17 fixture records, the actual
opening/summary/series explain plans use the existing
`{churchId: 1, status: 1, date: 1}` index: opening 3 documents / 7 keys,
summary and series 7 documents / 10 keys each. These measurements
demonstrate isolation, not production scale or snapshot guarantees.

Tests cover two tenants and currencies, array tenant, UTC endpoints,
Sunday and month grouping, opening/closing, VOID/pending/affectsCashFlow,
empty requested currency, projection regression, invalid BSON amounts and
non-finite sums, invalid/unassigned currency in opening and period,
safe valid number representations, malformed request and REST tenant
selection for the three existing endpoints.

The HTTP contract fixture runs in a separate Bun test process, as the
existing HTML adapter's APP_DIR import needs an application-entry mock.
The wrapper prevents that mock from influencing unrelated full-suite
controller/bootstrap tests. Run the fixture directly for its detailed
assertion count:
`bun test ./test/Reports/infrastructure/http/CashFlowContract.fixture.ts`.
