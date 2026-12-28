# Configuration and API v1

The host object owns one revision and a validated configuration document. The Control Center, configuration files and MCP use the same link schema. An owner export contains schema version 2, the host and a bounded list of links identified by stable UUID. Version 1 imports upgrade to a disabled focus policy; unsupported future versions are rejected. The complete version 2 configuration is bounded at 128 KB. Calendar references are installation-local identifiers. Credentials, guest data, session tokens, management secrets and public share keys are excluded. Copy settings to another installation only after mapping its calendars.

The editor loads a revision, validates the complete change and saves once. A stale revision yields HTTP 409. Reload and compare before reapplying. **Configuration** supports export, read-only validation and explicit atomic apply. Omitted links cannot be deleted from an existing installation. Disable them to preserve history. Duplicating copies settings into a disabled link with a fresh UUID and opaque sharing key. A slug labels an invitation and never grants access by itself.

## Change a duration from your agent

To try a change on a copy, grant the agent `links:read` and `links:write`. Ask “Duplicate my consultation invitation, set the copy to 60 minutes and leave it disabled.” The agent finds the original with `list_booking_links`, calls `duplicate_booking_link` with its ID and current revision, then calls `update_booking_link` with the returned `data.id`, new revision and `patch: {"duration": 60}`. Each write has its own request UUID.

Open **Control Center → Links** and find the copy marked **60 minutes · Disabled**. Choose **Edit** to inspect its settings before deciding whether to enable it. [Connect your agent](mcp.md)

The link editor previews draft wording and theme immediately. After the invitation is saved, its preview reads the same calendar availability as the guest link. Unsaved scheduling changes take effect after saving. Selecting a time in the preview only inspects it.

## Scheduling

UTC milliseconds identify instants. Host weekly windows are arrays from Monday through Sunday, with minute pairs in 0–1440. End 1440 means local midnight. Overnight weekly windows split into two local-day segments. Adjacent and overlapping windows merge. Dated overrides use inclusive ISO local dates and non-overnight windows. An exact-date override wins over a range. Overlapping ranges at the same specificity are invalid. An empty set closes that day.

The Control Center weekly overview shows recurring host and invitation hours together in the host timezone. It is not a forecast of bookable slots: exceptions, calendar conflicts, existing bookings, pauses, limits and other scheduling rules also apply. Invitation hours restrict host hours. The full availability and invitation editors remain available for exceptions, limits and other settings. A unified draft can change several weekly schedules in one revision-checked save; if the revision has changed, compare the current configuration before applying changes again.

A link can inherit host hours or restrict them. Host and link windows intersect after exceptions. Starts lie on a grid anchored to the beginning of each normalized intersection. Spring gaps disappear and fall folds produce distinct instants. The full buffered interval must fit one effective day segment. The default step is 15 minutes, notice 24 elapsed hours, horizon 30 host-local days, duration 30 minutes and buffers zero. The horizon is capped at 90 days. Guest timezone controls date pages and labels only.

The host and link may independently cap count and meeting minutes per host-local day and ISO week. The whole meeting charges its starting period. Pending writes and verified meetings consume capacity. A move protects both disjoint envelopes and deduplicates the same logical booking within a period. Past appointments still count within the period. Cancellation releases capacity after verification. Pausing or disabling affects new creates and moves. A host timezone change is rejected while retained allocations or existing dated exceptions depend on the old timezone.

## Focus time

Focus time is disabled by default. In **Calendars**, explicitly select a connected calendar for conflict coverage and save. In **Focus time**, choose an eligible Google or iCloud calendar, configure hours and enable the policy. iCloud also requires explicit focus-write authorization and verified privileges; iCloud focus writing is experimental and real-account interoperability has not been verified. Guest appointments continue to use the owned Google booking destination. Changing the focus destination does not move existing blocks, whose original calendars must stay selected while required.

The default focus policy allows one block per host-local day, 30, 45 or 60 elapsed minutes, a 15-minute grid, a 30-day horizon and no notice or buffers. Focus has its own hours and daily cap; guest pauses and guest quotas do not apply. Both kinds of reservation protect the same time and require complete selected-calendar coverage. An external event created after the final check can still conflict: providers do not offer an atomic reservation across calendars. Calendar sharing settings determine who can see private event details. No attendees, invitations or conference links are added to focus events. For safety, moves whose protected intervals overlap the original interval can be unavailable; cancel after verification and book a new time.

Use a separate `focus:read` or `focus:write` grant for an authorized MCP client. Supply the returned availability revision, exact start and a request UUID; retry an interrupted request with the same UUID and payload. An optional opaque intent key identifies one intended block across requests. Uncertain writes retain their holds for review. Owner recovery can release a verified deleted resource only when no unacknowledged write can still complete; otherwise the reservation stays protected. A scheduled block does not prove that work was completed.

## HTTP surfaces

The JSON REST API uses the `/api/v1` prefix for the routes below. The MCP server accepts Streamable HTTP at the separate origin-root path `/mcp`. REST POSTs use `application/json` and the configured Origin. Cookie-authenticated mutations also use the session's `X-CSRF` value. Public input is bounded. Validation errors contain field paths, never submitted values.

| Surface          | Routes                                                                                                                                                                                                                                                                                                                                         |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Invitation       | GET `/invites/{key}`, `/invites/{key}/slots?date=YYYY-MM-DD&zone=UTC`                                                                                                                                                                                                                                                                          |
| Create           | POST `/draft` obtains a draft cookie and CSRF value. POST `/invites/{key}/book` with action, link ID, request UUID, expected revision, selected UTC start, guest details, challenge and explicit confirmation.                                                                                                                                 |
| Status           | Use GET `/status?attempt=<create-request-uuid>` with the original draft cookie to recover that specific receipt. An authenticated selector with no matching create returns HTTP 404 with `status_unavailable`. Retry a lost create with its original request UUID. GET `/status` without a selector supports a draft with at most one booking. |
| Guest management | POST `/manage/exchange` with the fragment secret. GET `/manage/status` or `/manage/slots`. POST `/manage/mutate` with kind move or cancel, booking ID, expected booking version, revision and fresh request UUID.                                                                                                                              |
| Owner            | POST `/login` then GET `/admin/state`. POST `/admin/tools/{tool}` uses the shared tool input. Owner-only private routes manage calendars, tokens, exports, backup and recovery.                                                                                                                                                                |

The operation input uses `kind` for the action and `confirmed: true` for explicit intent. Errors such as stale revisions or slot changes require fresh input. A pending result needs polling. Never generate a second request UUID to resolve an ambiguous write. A complete current contract is available in the typed schemas in `src/domain/config.ts`, `src/runtime/bookings.ts` and `src/mcp/tools.ts`.

### Meeting location

Each invitation can generate Google Meet or use an existing HTTPS meeting URL. In **Links → Invitation → Meeting location**, choose the default and optionally allow guests to provide their own meeting link. Existing links generate Meet with guest overrides disabled. New bookings use the revised setting. A guest who reschedules keeps the meeting link chosen for the original booking.

Configuration files retain schema version 1. The optional `meeting` object accepts `method` (`google_meet` or `custom_url`) and a boolean `allowGuestOverride`. Include `url` for a custom default. Treat exported configuration as private. Room URLs can contain access parameters.

### Booking confirmation email

Enable Gmail in Notifications, enable confirmation emails globally, and opt in each booking link. Older files and links start with confirmation email off. The optional host and link field is called `confirmationEmail`. Both accept `enabled`, and optional `subject` and `body` objects keyed by `en` or `it`. Host settings also accept `senderName`, shared `signature` and language-specific `signatures`. A missing override inherits. An empty body or signature removes that section. An empty subject uses the localized default. The sender display name falls back to the host profile.

Paragraphs, _emphasis_, **strong emphasis** and explicit HTTPS links are supported. Insert variables with double braces, for example `{{guest.name}}`. The other variables are `host.name`, `booking.title`, `booking.date`, `booking.time`, `booking.duration` and `booking.timezone`. Subject and sender name allow up to 160 characters, each personal text up to 3,000, each link up to 2,048 bytes, and the two rendered bodies together up to 64 KiB. The existing 96 KB file bound applies. Changes affect new bookings. Preview either language with synthetic details, then save before sending a test to the verified mailbox.

Each entry in `links` can set `statistics: false` next to its stable `id` and `config`. Omit the field for default-on collection. The 96 KB scheduling configuration budget excludes this one optional boolean per link (up to 128). A configuration import replaces the per-link settings shown in its dry run. The owner can change a single link in Control Center → Statistics. See [booking link statistics](statistics.md).

Each invitation can define an optional calendar event title in English and Italian. Use the plain-text placeholders `{{host.name}}` and `{{guest.name}}`. An empty language falls back to the other language, then to the invitation title. The rendered event title is saved with the private booking details at creation and remains unchanged for retries and moves. Editing it does not change public invitation or social preview titles.
