# MCP DEV11.9 — optional expense vouchers

Delegated `confirm_expense` accepts an optional `file` via `openai/fileParams`:
`download_url` and `file_id` required; `mime_type` and `file_name` optional.
Preparation does not download or store files. No URL, query, original filename
or host ID is returned, stored or logged. Existing no-file and browser
confirmation flows remain. Failed attachment validation/upload cannot create a
new expense.

## Download boundary

Only exact observed hostnames `sdmntpreastus3.oaiusercontent.com` and
`oaisdmntprwestus3x01.blob.core.windows.net` are allowed by default.
`MCP_RECEIPT_DOWNLOAD_HOSTS` can add comma-separated, explicitly verified
exact hostnames; no wildcard, suffix, IP literal or additional enable flag.
HTTPS port 443, no credentials, fragment, redirects or compressed responses.
Resolve IPv4, reject non-public and mixed answers, then connect to the validated
literal address while preserving the exact TLS SNI, certificate identity and
HTTP Host. No second hostname resolution. Stream limit 10 MiB, 15s overall
deadline and caller cancellation. HTTP MIME and optional declared MIME are
validated using the existing PDF/JPEG/PNG/WebP signature check. An absent or
unsupported MIME fails closed; signature validation does not inspect the whole
document. Storage receives a sanitized filename and the exact bytes provided
by the host; the host may have transformed the initially uploaded document.

## Transaction and cleanup

Exact current user/church/client/grant and PENDING state are checked before
download; terminal replay never downloads or replaces a voucher.
`McpExpensePreparation` uses existing StorageProviderService before the
transaction, refreshes identity/grant/RBAC after upload, then passes the
voucher into the existing `CreateFinancialRecord.execute(args, tx)` alongside
the CAS and receipt. No new domain state, migration, financial use case,
post-commit update or storage system. The financial record is the authoritative
voucher source: read it by churchId + deterministic financialRecordId for a
concurrent winner/recovery, and delete only a known losing upload. Definitive
pre-transaction failures/aborts or terminal cancellation clean up unused
uploads. An uncertain commit/read result retains the candidate to avoid
deleting a committed voucher. Provider failure before returning a key or a crash
between upload and transaction can leave an orphan. Durable crash recovery
would require a staged claim such as the existing purchase protocol; this
candidate does not introduce that lifecycle.

Confirmation reports optional `voucherAttached`: true only for a known linked
voucher, false if verified absent, omitted if not verified. No key or link is
exposed. Omission of file registers without uploading; replay cannot add a file.
If another confirmation wins without an attachment, the response reports false
rather than claim the candidate file was attached.

## Income next step (not implemented)

`ManageMcpIncomeOperation.confirm(userId, operationId)` is MCP-specific
orchestration in Financial/applications; it has no input for a voucher.
The minimal change is to accept a trusted internal optional voucher, perform
download/upload after exact authorization/state admission, reauthorize before
the existing transaction, pass voucher to the existing CreateFinancialRecord
args, and reconcile unused uploads via the persisted financial record. It
requires explicit approval to modify that class. No separate ledger use case,
wrapper or post-commit write. Purchase attachment workflow is unchanged; its
identical media signature predicate was extracted for reuse.

## Verification

Synthetic local security/adapter/SDK tests, no external receipt, ERP or
production access. A separate Bun 1.5.0 TLS loopback probe used a temporary CA
and ephemeral port: correct Host/SNI with literal IP, wrong certificate
hostname rejected, timeout interrupted a stalled stream. Production adapter
rejects loopback and non-443 ports before transport. This demonstrates TLS
behavior, not live ChatGPT/CDN or real Mongo/storage compatibility.
