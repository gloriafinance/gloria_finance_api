# Telegram financial conversation

Glória Finance owns the state machine. Glória Assistance receives a completed request,
not every Telegram message. No financial entry is created by this change.

## Configuration

- Keep the existing bot token, webhook secret and URL.
- Allow Telegram updates `message` and `callback_query`.
- Redis is required for conversation sessions even when `CACHE_DRIVER=memory`.
- Configure `GLORIA_ASSISTANCE_URL` (full HTTPS endpoint) and
  `GLORIA_ASSISTANCE_TOKEN`. The HTTP client is an example, not a verified service contract.

## Flows

- Purchase: cost center → availability account → invoice attachments.
- Income: financial concept (INCOME) → availability account → attachments.
- Expense: financial concept (OUTGO) → cost center → availability account → attachments.

The main reply keyboard uses localized labels. Inline buttons refer to the session,
revision and option index, not to arbitrary user-supplied financial IDs. Catalogs are
tenant scoped and active. Users must have the existing purchase or financial record
permission (or be a superuser). Authorization is rechecked at dispatch processing using
the existing RBAC service, including its existing cache policy.

One unfinished operation per linked user/church/chat. Redis session TTL: 30 minutes
after the last state mutation. Use /cancel or the inline Cancel button. Files are
referenced by Telegram file ID, with at most five JPEG/PNG/PDF files of 5 MiB each.
Each album photo is a separate update. Wait for the bot acknowledgement of each
attachment before pressing Finish. The bot requires an explicit Finish rather than
guessing when an album has ended.

The Redis lock serializes session updates, its lease is checked on writes, and busy
requests receive a retryable HTTP error. Update IDs are retained for 48 hours.
The revision invalidates buttons from old steps and uploads. The draft is cleared
only after BullMQ acknowledges the job (ID = session UUID). Configure Redis persistence
and no-eviction policies appropriate for production; Redis is not an accounting ledger.

## Example Assistance contract

POST to GLORIA_ASSISTANCE_URL; Bearer token; Idempotency-Key = requestId.

JSON body:
```json
{
  "requestId": "session-uuid",
  "action": "REGISTER_PURCHASE",
  "churchId": "church-id",
  "userId": "user-id",
  "costCenterId": "center-id",
  "availabilityAccountId": "account-id",
  "attachments": [{"mimeType":"image/jpeg","data":"BASE64"}]
}
```

Example JSON response: `{"payload":{}}` (actual financial payload schema TBD).
The sample client requires a payload object and stores it for 48 hours in
`telegram:assistance:result:<encoded churchId>:<encoded userId>:<sessionId>`.
It does not trust or execute the payload. A future consumer must validate the actual
purchase/financial record DTO, resolve the purchase financialConceptId within the
church, validate period and permissions, store supporting documents, confirm and
register the operation idempotently. Assistance must honor Idempotency-Key to avoid
repeated generation when the network or Redis fails after a successful response.

Queue worker retries three times and failed jobs are retained seven days for review.
A best-effort final failure notification is sent to an authorized linked user. Manual
reconciliation of failed jobs and durable financial record registration are outside this example. Do not deploy without confirming
the real Assistance contract, data retention, and end-to-end behavior.

## Tests

`bun test test/Webhook/Telegram.controller.spec.ts test/Webhook/TelegramFlow.spec.ts`
and `bun run typecheck`. Integration tests with real Redis, Telegram and Assistance
are needed before release.

