# MCP agenda event creation (DEV12.1)

Disabled unless `MCP_ENABLED=true` and `MCP_AGENDA_ENABLED=true`.
Existing OAuth clients must explicitly extend their approved scope list and
obtain new user consent for `mcp:agenda:create`, distinct from
`mcp:agenda:read`; simple reconnect with the old host scope list does not
grant it. The same client ID and callback remain valid. All three tools
require fresh `schedule:configure` exactly as the manual POST /api/v1/schedule.

- `search_agenda_options`: page of 20 approved member names and IDs or active
  department names and IDs, scoped to the authenticated church. Optional
  literal, case-insensitive name search. No emails, documents, birthdates or
  contacts. Disambiguate names conversationally; use IDs only internally.
- `prepare_agenda_event`: one concrete event, with a title, existing event
  type, absolute UTC start/end, IANA timezone, location, director, visibility,
  explicit teams (empty when none) and optional preacher/description. Guests
  may be identified by their name without member ID only when declared as
  guests. The existing assignment resolver canonicalizes member/department
  names and enforces the approved/active tenant selection. Existing aggregate
  validates range/type/visibility and duplicate participants/teams. Use
  effective church timezone when unambiguous, otherwise ask; show dates/times
  in the selected timezone. No guessed dates/recurrence. The immutable
  proposal expires after 15 minutes and does not persist a Schedule event.
- `confirm_agenda_event`: receives only the prepared operation ID after user
  approval in the conversation. Executes the unchanged `CreateScheduleEvent`
  case once with the authenticated user/church. The event is saved as
  **DRAFT**, never published or notified; the response identifies only the
  created draft. OAuth is delegated permission, not evidence of a personal
  gesture inside every supported host.

Each operation is bound to its original user, church, OAuth client and
grant generation. The new `mcp_agenda_operations` collection has a unique
operation-ID index and an atomic PENDING→CONFIRMING claim. The claim removes the proposal body and purge date atomically; the
winning request keeps the body in memory. Abandoned proposals are removed
by Mongo TTL one hour after expiry (eventual deletion); claimed operations
retain only binding, state and optional receipt, never participant names.
A successful receipt stores scheduleId. Replays return
CREATED without new writes; no second creation on a concurrent call.
Known pre-upsert domain failures (invalid assignment/event or missing
church) return REJECTED without creating an event; the pastor may prepare
a corrected proposal. No personal data is retained in rejected records.
CONFIRMING means in-flight or outcome unknown: do not create another
proposal for the same activity; inspect the existing manual calendar.
No automatic retry of a non-idempotent existing CreateScheduleEvent after
a crash or unknown commit. The residual uncertainty is intentional rather
than adding a second event persistence path; incomplete operation rows
remain available for operational reconciliation. None of the tools enqueues
reminders, changes existing events, or changes finance records.

The manual flow creates DRAFT in `CreateScheduleEvent` and publishes
separately via `ChangeScheduleEventStatus` (PATCH /api/v1/schedule/:scheduleId/status;
schedule:configure). Published events participate in the existing daily
NotifyScheduleDay scheduler and public list when visibility is PUBLIC.
Publication is a separate future MCP capability/consent; no repeated
notifications, recurrence engine, update/delete or FCM changes are introduced.

Release gate: the existing CreateScheduleEvent logger previously attached
the complete request (including names, actor IDs and descriptions).
A separate logging-only PR must be reviewed and merged before enabling
MCP agenda creation. No change to its business logic is part of DEV12.1.
Validate the real Mongo/HTTP integration test in the isolated fixture; no
production events or notifications are part of these tests.

## Incremental consent (DEV12.3)

The three agenda descriptors advertise `_meta.securitySchemes` with
`oauth2` and `mcp:agenda:create`. For an existing verified grant lacking
the agenda scope, a descriptor can be discoverable **only** when the runtime
has enabled the capability, the verified host OAuth client registration
permits that scope, and the current ERP RBAC grants `schedule:configure`.
Discovery is not execution authority. A single locked tool call returns
`isError: true` plus `_meta["mcp/www_authenticate"]` with
`insufficient_scope`, exact required scope and protected resource metadata.
No business handler runs, no data is returned, and no grant is modified.
Missing/invalid tokens and permission denial keep their existing 401/403
behavior. Legacy batches containing locked calls fail before any call
executes. Other scopes/tools retain existing catalogue rules.

The same OAuth client must have been extended through the existing private
`host-scope-update` operator flow. A capable host can then refresh its
tool metadata and step up via explicit reauthorization; the host must
request the **union** of its previous scopes and agenda creation. The
authorization server neither adds scopes silently nor edits the signed
request; consent denial keeps the previous ACTIVE generation. Successful
consent creates a new grant and replaces the old generation as before.
If a host proposes only agenda and omits existing scopes, deny that consent
rather than lose access. Refresh does not itself grant anything.

This follows the [MCP step-up contract](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization#step-up-authorization-flow)
and [OpenAI tool-level authentication signaling](https://developers.openai.com/plugins/build/auth#triggering-authentication-ui).
The installed SDK 2.6.0 supports the documented `_meta` mirror rather than
a top-level tool securitySchemes property. The host's actual UI behavior,
including retention of old scopes, must still be validated; not all MCP
clients implement incremental OAuth or the OpenAI-specific result metadata.
No public plugin configuration is changed.
